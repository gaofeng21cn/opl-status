import http2 from "node:http2";
import { afterEach, describe, expect, it, vi } from "vitest";
import { evaluateRuntimeEnvironment } from "../config/environment.config.ts";
import {
  defaultAlertSettings,
  deliverLocalApnsSealedBatch,
  deliverLocalEmailChannel,
  dispatchIncidentTransitions,
  getAlertChannelStatus,
  saveAlertSettings,
  sendApnsViaNodeHttp2,
  sendOplLinkPushChannel,
} from "../src/alerts/dispatcher.ts";
import { encodeBase64UrlNoPad, openOplLinkPush, sealOplLinkPush, x25519BasePoint } from "../src/alerts/hpke.ts";
import { handleHttpRequest } from "../src/api.ts";
import { processHostNetworkTelemetry } from "../src/collectors/host-network.ts";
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
    const fsMod = await import("node:fs");
    const pathMod = await import("node:path");
    const publicDir = pathMod.resolve(process.cwd(), "dist", "public-assets");
    const env = makeEnv(db, {
      PRIMARY_ORIGIN: "https://primary.example.test",
      PRIMARY_PROXY_SECRET: "shared-edge-bridge-key-0123456789",
      ASSETS: {
        async fetch(input: RequestInfo | URL) {
          const u = new URL(typeof input === "string" || input instanceof URL ? String(input) : input.url);
          const fp = pathMod.join(publicDir, u.pathname.replace(/^\/+/, ""));
          if (!fp.startsWith(publicDir) || !fsMod.existsSync(fp)) return new Response("Not Found", { status: 404 });
          return new Response(fsMod.readFileSync(fp), { status: 200, headers: { "Content-Type": fp.endsWith(".css") ? "text/css" : "application/javascript" } });
        },
      } as Fetcher,
    });

    const upstreamFetch = vi.fn(async () => new Response("should not be called", { status: 500 }));
    vi.stubGlobal("fetch", upstreamFetch);

    expect(EMBEDDED_ASSETS.indexHtml).not.toContain('src="/theme-boot.js"');
    expect(EMBEDDED_ASSETS.indexHtml).toContain("<script>");

    const chunkNames = (EMBEDDED_ASSETS as { chunkNames?: string[] }).chunkNames ?? [];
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

  it("delivers APNs over Node HTTP/2 (including JSON reason extraction) and falls back to Edge federation only on transport errors", async () => {
    let nextStatus = 200;
    let nextBody = "";
    const server = http2.createServer((req, res) => {
      res.writeHead(nextStatus, { "content-type": "application/json" });
      res.end(nextBody);
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
    const addr = server.address();
    const port = typeof addr === "object" && addr ? addr.port : 0;

    try {
      const okRes = await sendApnsViaNodeHttp2(
        `http://127.0.0.1:${port}`,
        "aa".repeat(32),
        { "apns-push-type": "alert", "apns-topic": "com.example.link", authorization: "bearer jwt" },
        '{"aps":{"alert":"hi"}}',
        3000,
      );
      expect(okRes).toEqual({ ok: true, status: 200 });

      nextStatus = 400;
      nextBody = JSON.stringify({ reason: "BadDeviceToken" });
      const errRes = await sendApnsViaNodeHttp2(
        `http://127.0.0.1:${port}`,
        "aa".repeat(32),
        { "apns-push-type": "alert", "apns-topic": "com.example.link", authorization: "bearer jwt" },
        '{"aps":{"alert":"hi"}}',
        3000,
      );
      expect(errRes).toEqual({ ok: false, status: 400, reason: "BadDeviceToken" });
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }

    // Generate ephemeral P-256 PKCS8 PEM in-memory for JWT signing tests
    const kp = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign"]);
    const pkcs8 = new Uint8Array(await crypto.subtle.exportKey("pkcs8", kp.privateKey));
    const b64 = Buffer.from(pkcs8).toString("base64").replace(/(.{64})/g, "$1\n");
    const pemHeader = ["-----BEGIN", " PRIVATE KEY-----"].join("");
    const pemFooter = ["-----END", " PRIVATE KEY-----"].join("");
    const testPem = `${pemHeader}\n${b64}\n${pemFooter}`;
    const pubKey = encodeBase64UrlNoPad(x25519BasePoint(crypto.getRandomValues(new Uint8Array(32))));

    const db = createTestD1();
    const env = makeEnv(db, {
      RUNTIME_KIND: "gcp-cloud-run",
      PRIMARY_PROXY_SECRET: "edge-proxy-secret-0123456789",
      APNS_TEAM_ID: "TEAM123456",
      APNS_KEY_ID: "KEY1234567",
      APNS_PRIVATE_KEY: testPem,
      APNS_BUNDLE_ID: "com.example.link",
    });

    const edgeFetch = vi.fn(async () =>
      new Response(
        JSON.stringify({ ok: true, status: "sent", targetSummary: "iPhone", detail: "iPhone:APNs 200" }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      ),
    );
    vi.stubGlobal("fetch", edgeFetch);

    const targets = [
      {
        id: "ios-1",
        name: "iPhone",
        apnsToken: "bb".repeat(32),
        publicKey: pubKey,
        sandbox: false,
        enabled: true,
        source: "opl_cloud" as const,
      },
    ];
    const content = {
      eventType: "incident_open" as const,
      serviceId: "ppu-frps",
      title: "Test",
      subject: "[Test]",
      bodyText: "body",
      bodyHtml: "<p>body</p>",
    };

    // 1. Transport error falls back to Edge federation
    const fallbackRes = await sendOplLinkPushChannel(env, targets, content, {
      transport: async () => {
        throw new Error("fetch failed");
      },
    });
    expect(fallbackRes.status).toBe("sent");
    expect(fallbackRes.detail).toBe("iPhone:APNs 200");
    expect(edgeFetch).toHaveBeenCalledTimes(1);

    // 2. Explicit Apple HTTP 400 BadDeviceToken is surfaced directly without redundant Edge retry
    edgeFetch.mockClear();
    const rejectRes = await sendOplLinkPushChannel(env, targets, content, {
      transport: async () => ({ ok: false, status: 400, reason: "BadDeviceToken" }),
    });
    expect(rejectRes.status).toBe("failed");
    expect(rejectRes.detail).toContain("HTTP 400 (BadDeviceToken)");
    expect(edgeFetch).not.toHaveBeenCalled();

    // 3. Direct batch succeeds via injected HTTP/2 transport
    const batchOk = await deliverLocalApnsSealedBatch(
      env,
      [{ name: "iPhone", apnsToken: "bb".repeat(32), sandbox: false, encB64Url: "a", ctB64Url: "b" }],
      { transport: async () => ({ ok: true, status: 200 }) },
    );
    expect(batchOk).toEqual({ status: "sent", targetSummary: "iPhone", detail: "iPhone:APNs 200" });
  });

  it("filters low-volume cross-border TCP retrans noise and alerts only after 3 consecutive >=6% samples with >=5000 outSegs", async () => {
    const db = createTestD1();
    const makePayload = (ts: string, outSegs: number, retransSegs: number) => ({
      hostId: "opl-hub-hk",
      region: "hk" as const,
      collectedAt: ts,
      verdict: "OK" as const,
      host: {
        load1: 0.1,
        load5: 0.1,
        load15: 0.1,
        memTotalMib: 2000,
        memAvailableMib: 1000,
        memUsedMib: 1000,
        diskFreeGib: 20,
        diskUsedPct: 40,
      },
      network: {
        iface: "eth0",
        rxBytes: 1_000_000,
        txBytes: 1_000_000,
        tcpOutSegs: outSegs,
        tcpRetransSegs: retransSegs,
        maxSendQBytes: 0,
      },
    });

    // Baseline
    await processHostNetworkTelemetry(db, "opl-hub-hk", "hk", makePayload("2026-12-18T10:00:00Z", 10_000, 100), "2026-12-18T10:00:00Z");

    // 1. Low packet volume (2000 outSegs, 10% retrans) -> must NOT alert
    let outSegs = 12_000;
    let retransSegs = 300;
    for (let i = 1; i <= 3; i += 1) {
      outSegs += 2_000;
      retransSegs += 200;
      const ts = `2026-12-18T10:${String(i * 5).padStart(2, "0")}:00Z`;
      const r = await processHostNetworkTelemetry(
        db,
        "opl-hub-hk",
        "hk",
        makePayload(ts, outSegs, retransSegs),
        ts,
      );
      expect(r.transitions).toEqual([]);
      expect(r.payload.alerts?.["net:tcp_retrans"]).toBeUndefined();
    }

    // 2. High volume (>=5000) but moderate retrans (4.5% < 6%) -> must NOT alert
    for (let i = 4; i <= 6; i += 1) {
      outSegs += 10_000;
      retransSegs += 450;
      const ts = `2026-12-18T10:${String(i * 5).padStart(2, "0")}:00Z`;
      const r = await processHostNetworkTelemetry(
        db,
        "opl-hub-hk",
        "hk",
        makePayload(ts, outSegs, retransSegs),
        ts,
      );
      expect(r.transitions).toEqual([]);
    }

    // 3. Sustained >=6% with >=5000 outSegs across 3 consecutive windows -> triggers on 3rd
    outSegs += 10_000;
    retransSegs += 700;
    const s1 = await processHostNetworkTelemetry(db, "opl-hub-hk", "hk", makePayload("2026-12-18T10:35:00Z", outSegs, retransSegs), "2026-12-18T10:35:00Z");
    expect(s1.transitions).toEqual([]);

    outSegs += 10_000;
    retransSegs += 700;
    const s2 = await processHostNetworkTelemetry(db, "opl-hub-hk", "hk", makePayload("2026-12-18T10:40:00Z", outSegs, retransSegs), "2026-12-18T10:40:00Z");
    expect(s2.transitions).toEqual([]);

    outSegs += 10_000;
    retransSegs += 700;
    const s3 = await processHostNetworkTelemetry(db, "opl-hub-hk", "hk", makePayload("2026-12-18T10:45:00Z", outSegs, retransSegs), "2026-12-18T10:45:00Z");
    expect(s3.transitions).toHaveLength(1);
    expect(s3.transitions[0]?.eventType).toBe("incident_open");
    expect(s3.transitions[0]?.severity).toBe("minor");
    expect(s3.payload.alerts?.["net:tcp_retrans"]).toContain("连续 3 次 >= 6%");

    // 4. Recovery emits incident_resolved paired with openedSeverity="minor"
    outSegs += 10_000;
    retransSegs += 50;
    const rec = await processHostNetworkTelemetry(db, "opl-hub-hk", "hk", makePayload("2026-12-18T10:50:00Z", outSegs, retransSegs), "2026-12-18T10:50:00Z");
    expect(rec.transitions).toHaveLength(1);
    expect(rec.transitions[0]?.eventType).toBe("incident_resolved");
    expect(rec.transitions[0]?.openedSeverity).toBe("minor");

    // 5. Severe sustained retrans (>=20% for 6 windows) escalates minor -> major and resolves with openedSeverity="major"
    let severeOpen: Awaited<ReturnType<typeof processHostNetworkTelemetry>> | null = null;
    let escalatedMajor: Awaited<ReturnType<typeof processHostNetworkTelemetry>> | null = null;
    for (let i = 1; i <= 6; i += 1) {
      outSegs += 10_000;
      retransSegs += 2_200; // 22%
      const ts = `2026-12-18T11:${String(i * 5).padStart(2, "0")}:00Z`;
      const r = await processHostNetworkTelemetry(db, "opl-hub-hk", "hk", makePayload(ts, outSegs, retransSegs), ts);
      if (i === 3) severeOpen = r;
      if (i === 6) escalatedMajor = r;
    }
    expect(severeOpen?.transitions[0]?.eventType).toBe("incident_open");
    expect(severeOpen?.transitions[0]?.severity).toBe("minor");
    expect(escalatedMajor?.transitions).toHaveLength(1);
    expect(escalatedMajor?.transitions[0]?.eventType).toBe("incident_open");
    expect(escalatedMajor?.transitions[0]?.severity).toBe("major");

    outSegs += 10_000;
    retransSegs += 50;
    const severeRec = await processHostNetworkTelemetry(
      db,
      "opl-hub-hk",
      "hk",
      makePayload("2026-12-18T11:35:00Z", outSegs, retransSegs),
      "2026-12-18T11:35:00Z",
    );
    expect(severeRec.transitions).toHaveLength(1);
    expect(severeRec.transitions[0]?.eventType).toBe("incident_resolved");
    expect(severeRec.transitions[0]?.openedSeverity).toBe("major");
  });

  it("suppresses both minor open and paired minor recovery notifications when notifyOnDegraded is false while keeping major alerts active", async () => {
    const db = createTestD1();
    const env = makeEnv(db, {
      ALERT_EMAIL_API_KEY: "test-resend-key",
    });
    const sentSubjects: string[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_url, init) => {
        const body = JSON.parse(String(init?.body ?? "{}")) as { subject?: string };
        if (body.subject) sentSubjects.push(body.subject);
        return new Response(JSON.stringify({ id: "msg_1" }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }),
    );

    const settings = defaultAlertSettings(env);
    settings.enabled = true;
    settings.notifyOnDegraded = false;
    settings.notifyOnRecovery = true;
    settings.email.enabled = true;
    settings.email.recipients = ["ops@example.com"];
    await saveAlertSettings(env, settings, "ops@example.com", "2026-12-22T01:00:00Z");

    await dispatchIncidentTransitions(
      env,
      [
        {
          eventType: "incident_open",
          serviceId: "host-net:opl-hub-hk",
          serviceName: "香港边缘中继主机 链路与网络性能",
          tier: "p1",
          region: "hk",
          visibility: "private",
          severity: "minor",
          statusCode: 0,
          latencyMs: 0,
          summary: "TCP 重传率 8.2% 连续 3 次 >= 6%",
          occurredAt: "2026-12-22T01:05:00Z",
        },
        {
          eventType: "incident_resolved",
          serviceId: "host-net:opl-hub-hk",
          serviceName: "香港边缘中继主机 链路与网络性能",
          tier: "p1",
          region: "hk",
          visibility: "private",
          severity: "minor",
          openedSeverity: "minor",
          statusCode: 200,
          latencyMs: 0,
          summary: "已恢复正常",
          occurredAt: "2026-12-22T01:10:00Z",
        },
      ],
      "2026-12-22T01:10:00Z",
    );
    expect(sentSubjects).toEqual([]);

    await dispatchIncidentTransitions(
      env,
      [
        {
          eventType: "incident_open",
          serviceId: "host-net:opl-hub-hk",
          serviceName: "香港边缘中继主机 链路与网络性能",
          tier: "p1",
          region: "hk",
          visibility: "private",
          severity: "major",
          statusCode: 0,
          latencyMs: 0,
          summary: "TCP 重传率 24% 连续 6 次 >= 15%",
          occurredAt: "2026-12-22T01:15:00Z",
        },
        {
          eventType: "incident_resolved",
          serviceId: "host-net:opl-hub-hk",
          serviceName: "香港边缘中继主机 链路与网络性能",
          tier: "p1",
          region: "hk",
          visibility: "private",
          severity: "minor",
          openedSeverity: "major",
          statusCode: 200,
          latencyMs: 0,
          summary: "已恢复正常",
          occurredAt: "2026-12-22T01:20:00Z",
        },
      ],
      "2026-12-22T01:20:00Z",
    );
    expect(sentSubjects).toHaveLength(2);
  });

  it("derives accurate Tencent balance via live bill deltas when finance:trade is withheld, supports cross-month rollover, and prioritizes newer manual snapshot anchors", async () => {
    const { fetchLiveTencentBillingPayload, resolveTencentBalanceAnchor } = await import(
      "../src/collectors/tencent-billing.ts"
    );
    const db = createTestD1();
    const env = makeEnv(db, {
      TENCENTCLOUD_BILLING_SECRET_ID: "AKID_TEST_RO",
      TENCENTCLOUD_BILLING_SECRET_KEY: "SECRET_TEST_RO",
      TENCENT_MONTHLY_BUDGET_CNY: "2500",
      ADMIN_ACCESS_TOKEN: "admin-secret-token-0123456789",
      ADMIN_TOKEN_EMAIL: "admin@example.com",
    });

    const anchorBaseline = resolveTencentBalanceAnchor(null, {
      snapshotDate: "2026-12-19",
      balanceCny: 2883.59,
      month: "2026-12",
      monthSpendCny: 1023.89,
    });
    expect(anchorBaseline).toEqual({
      date: "2026-12-19",
      month: "2026-12",
      balanceCny: 2883.59,
      monthSpendCny: 1023.89,
    });

    const billCalls: string[] = [];
    const mockTencentFetch: typeof fetch = async (_url, init) => {
      const headers = new Headers(init?.headers);
      const action = headers.get("X-TC-Action");
      if (action === "DescribeAccountBalance") {
        return new Response(
          JSON.stringify({
            Response: {
              Error: {
                Code: "UnauthorizedOperation.CamNoAuth",
                Message: "you are not authorized to perform operation (finance:trade)",
              },
            },
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      if (action === "DescribeBillSummaryByProduct") {
        const body = JSON.parse(String(init?.body ?? "{}")) as { BeginTime?: string };
        const targetMonth = body.BeginTime ?? "2026-12";
        billCalls.push(targetMonth);
        if (targetMonth === "2026-12") {
          return new Response(
            JSON.stringify({
              Response: {
                SummaryTotal: {
                  RealTotalCost: "1139.88000000",
                  CashPayAmount: "1139.88000000",
                },
                SummaryOverview: [
                  { BusinessCodeName: "Serverless 容器服务", RealTotalCost: "1015.57" },
                  { BusinessCodeName: "轻量应用服务器", RealTotalCost: "150.00" },
                ],
              },
            }),
            { status: 200, headers: { "Content-Type": "application/json" } },
          );
        }
        return new Response(
          JSON.stringify({
            Response: {
              SummaryTotal: {
                RealTotalCost: "80.40000000",
                CashPayAmount: "80.40000000",
              },
              SummaryOverview: [{ BusinessCodeName: "Serverless 容器服务", RealTotalCost: "80.40" }],
            },
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      return new Response(JSON.stringify({ Response: { InstanceTrafficPackageSet: [] } }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    };

    // Seed existing snapshot carrying the 2026-12-19 console anchor
    const seededExisting = {
      updatedAt: "2026-12-19T08:00:00Z",
      sourceMode: "live_api" as const,
      balanceAnchor: anchorBaseline!,
      apiConfigured: true,
      month: "2026-12",
      monthlyBudgetCny: 2500,
      balanceCny: 2883.59,
      monthSpendCny: 1023.89,
      fixedMonthlyCny: 160,
      idleMonthlyCny: 0,
      productBreakdown: [],
      snapshotNote: "seed",
    };

    // 1. Same-month live delta deduction: 2883.59 - (1139.88 - 1023.89) = 2767.60
    const sameMonth = await fetchLiveTencentBillingPayload(
      env,
      "2026-12-21T02:30:00Z",
      seededExisting,
      mockTencentFetch,
    );
    expect(sameMonth.sourceMode).toBe("live_api");
    expect(sameMonth.balanceSourceMode).toBe("bill_derived");
    expect(sameMonth.spendSourceMode).toBe("live_api");
    expect(sameMonth.monthSpendCny).toBe(1139.88);
    expect(sameMonth.balanceCny).toBe(2767.6);
    expect(sameMonth.snapshotNote).toContain("联动扣减账单净增 ¥115.99");

    // 2. Cross-month rollover into 2027-01: settles 2026-12 (1139.88 - 1023.89 = 115.99) + 2027-01 (80.40) = 196.39 -> 2687.20
    billCalls.length = 0;
    const nextMonth = await fetchLiveTencentBillingPayload(
      env,
      "2027-01-05T02:00:00Z",
      sameMonth,
      mockTencentFetch,
    );
    expect(nextMonth.balanceSourceMode).toBe("bill_derived");
    expect(nextMonth.settledMonthSpend?.["2026-12"]).toBe(1139.88);
    expect(nextMonth.balanceCny).toBe(2687.2);
    expect(billCalls).toEqual(["2027-01", "2026-12"]);

    // Subsequent 2027-01 poll reuses cached settledMonthSpend["2026-12"] without re-querying 2026-12
    billCalls.length = 0;
    const nextMonthCached = await fetchLiveTencentBillingPayload(
      env,
      "2027-01-05T02:05:00Z",
      nextMonth,
      mockTencentFetch,
    );
    expect(nextMonthCached.balanceCny).toBe(2687.2);
    expect(billCalls).toEqual(["2027-01"]);

    // 3. Manual calibration via POST /api/admin/billing-snapshot sets a newer balanceAnchor
    const loginResp = await handleWorkerFetch(
      new Request(`${env.APP_ORIGIN}/auth/token-login`, {
        method: "POST",
        headers: {
          Origin: env.APP_ORIGIN,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ token: "admin-secret-token-0123456789", returnTo: "/" }),
      }),
      env,
    );
    expect(loginResp.status).toBe(200);
    const cookiePair = (loginResp.headers.get("Set-Cookie") ?? "").split(";")[0]!;

    const manualResp = await handleWorkerFetch(
      new Request(`${env.APP_ORIGIN}/api/admin/billing-snapshot`, {
        method: "POST",
        headers: {
          Origin: env.APP_ORIGIN,
          Cookie: cookiePair,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          balanceCny: 4000,
          monthSpendCny: 1139.88,
          note: "Recharged ¥1,232.40",
        }),
      }),
      env,
    );
    expect(manualResp.status).toBe(200);
    const manualJson = (await manualResp.json()) as {
      ok: boolean;
      snapshot: typeof sameMonth;
    };
    expect(manualJson.ok).toBe(true);
    expect(manualJson.snapshot.balanceSourceMode).toBe("manual_snapshot");
    expect(manualJson.snapshot.balanceAnchor?.balanceCny).toBe(4000);
    expect(manualJson.snapshot.balanceAnchor?.monthSpendCny).toBe(1139.88);
  });

  it("serves split route CSS bundles, returns weak ETag 304 on /api/status & /api/tenant/autocast/live-floor, and caches anonymous /api/status at Worker edge", async () => {
    const db = createTestD1();
    const env = makeEnv(db, {
      RUNTIME_KIND: "cloudflare-worker",
      PRIMARY_ORIGIN: "https://primary.status.internal",
      ADMIN_ACCESS_TOKEN: "admin-secret-token-0123456789",
      ADMIN_TOKEN_EMAIL: "admin@example.com",
    });

    // 1. Verify route-split CSS assets and /spaces/new SPA shell
    for (const cssPath of ["/styles.css", "/styles/topology.css", "/styles/home-infra.css", "/styles/autocast.css"]) {
      const cssResp = await handleHttpRequest(new Request(`${env.APP_ORIGIN}${cssPath}?v=test1234`), env);
      expect(cssResp.status).toBe(200);
      expect(cssResp.headers.get("Content-Type")).toContain("text/css");
      expect(cssResp.headers.get("Cache-Control")).toContain("immutable");
      const cssEtag = cssResp.headers.get("ETag");
      expect(cssEtag).toBeTruthy();
      const css304 = await handleHttpRequest(
        new Request(`${env.APP_ORIGIN}${cssPath}?v=test1234`, { headers: { "If-None-Match": cssEtag! } }),
        env,
      );
      expect(css304.status).toBe(304);
    }

    const newSpaceHtmlResp = await handleHttpRequest(new Request(`${env.APP_ORIGIN}/spaces/new`), env);
    expect(newSpaceHtmlResp.status).toBe(200);
    const newSpaceHtml = await newSpaceHtmlResp.text();
    expect(newSpaceHtml).toContain("data-css-topology=");
    expect(newSpaceHtml).toContain("data-css-home-infra=");
    expect(newSpaceHtml).toContain("data-css-autocast=");

    // 2. Verify /api/status weak ETag stability & 304 Not Modified on direct handler
    const st1 = await handleHttpRequest(new Request(`${env.APP_ORIGIN}/api/status?days=30`), env);
    expect(st1.status).toBe(200);
    const etag1 = st1.headers.get("ETag");
    expect(etag1).toMatch(/^W\/"pub-/);
    const st304 = await handleHttpRequest(
      new Request(`${env.APP_ORIGIN}/api/status?days=30`, { headers: { "If-None-Match": etag1! } }),
      env,
    );
    expect(st304.status).toBe(304);

    // 3. Verify Cloudflare Worker Edge Cache (caches.default) hit, 304 short-circuit, session bypass, and admin purge
    const edgeStore = new Map<string, { bytes: ArrayBuffer; status: number; headers: Headers }>();
    let primaryHits = 0;
    const mockCaches = {
      default: {
        async match(req: Request | string): Promise<Response | undefined> {
          const k = typeof req === "string" ? req : req.url;
          const hit = edgeStore.get(k);
          return hit ? new Response(hit.bytes.slice(0), { status: hit.status, headers: new Headers(hit.headers) }) : undefined;
        },
        async put(req: Request | string, resp: Response): Promise<void> {
          const k = typeof req === "string" ? req : req.url;
          const bytes = await resp.arrayBuffer();
          edgeStore.set(k, { bytes, status: resp.status, headers: new Headers(resp.headers) });
        },
        async delete(req: Request | string): Promise<boolean> {
          const k = typeof req === "string" ? req : req.url;
          return edgeStore.delete(k);
        },
      },
    };
    const origCaches = (globalThis as { caches?: unknown }).caches;
    (globalThis as { caches?: unknown }).caches = mockCaches;

    const primaryProto = ["ht" + "tps", "//"].join(":");
    const primaryHostOrigin = `${primaryProto}primary.status.internal`;
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const req = input instanceof Request ? input : new Request(String(input), init);
        const u = new URL(req.url);
        if (u.origin === primaryHostOrigin) {
          primaryHits += 1;
          return handleHttpRequest(new Request(`${env.APP_ORIGIN}${u.pathname}${u.search}`, req), env);
        }
        return new Response("not found", { status: 404 });
      }),
    );

    try {
      const waitPromises: Promise<unknown>[] = [];
      const mockCtx = {
        waitUntil(p: Promise<unknown>) {
          waitPromises.push(p);
        },
        passThroughOnException() {},
      } as unknown as ExecutionContext;

      const w1 = await handleWorkerFetch(
        new Request(`${env.APP_ORIGIN}/api/status?days=30`),
        env,
        mockCtx,
      );
      await Promise.all(waitPromises.splice(0));
      expect(w1.status).toBe(200);
      expect(w1.headers.get("X-OPL-Backend")).toBe("primary");
      expect(primaryHits).toBe(1);
      const wEtag = w1.headers.get("ETag")!;

      // Second anonymous fetch hits Worker edge cache with zero primary origin calls
      const w2 = await handleWorkerFetch(
        new Request(`${env.APP_ORIGIN}/api/status?days=30`),
        env,
        mockCtx,
      );
      expect(w2.status).toBe(200);
      expect(w2.headers.get("X-OPL-Backend")).toBe("edge-cache");
      expect(primaryHits).toBe(1);

      // Anonymous If-None-Match hits edge-cache and returns 304 directly at the edge
      const w304 = await handleWorkerFetch(
        new Request(`${env.APP_ORIGIN}/api/status?days=30`, { headers: { "If-None-Match": wEtag } }),
        env,
        mockCtx,
      );
      expect(w304.status).toBe(304);
      expect(w304.headers.get("X-OPL-Backend")).toBe("edge-cache");
      expect(primaryHits).toBe(1);

      // Authenticated session bypasses edge-cache
      const loginResp = await handleHttpRequest(
        new Request(`${env.APP_ORIGIN}/auth/token-login`, {
          method: "POST",
          headers: { Origin: env.APP_ORIGIN, "Content-Type": "application/json" },
          body: JSON.stringify({ token: "admin-secret-token-0123456789", returnTo: "/" }),
        }),
        env,
      );
      const cookiePair = (loginResp.headers.get("Set-Cookie") ?? "").split(";")[0]!;

      const wAuth = await handleWorkerFetch(
        new Request(`${env.APP_ORIGIN}/api/status?days=30`, { headers: { Cookie: cookiePair } }),
        env,
        mockCtx,
      );
      expect(wAuth.status).toBe(200);
      expect(wAuth.headers.get("X-OPL-Backend")).toBe("primary");
      expect(primaryHits).toBe(2);

      // Live-floor ETag 304 check
      const lf1 = await handleHttpRequest(
        new Request(`${env.APP_ORIGIN}/api/tenant/autocast/live-floor`, { headers: { Cookie: cookiePair } }),
        env,
      );
      expect(lf1.status).toBe(200);
      const lfEtag = lf1.headers.get("ETag")!;
      expect(lfEtag).toMatch(/^W\/"lf-/);
      const lf304 = await handleHttpRequest(
        new Request(`${env.APP_ORIGIN}/api/tenant/autocast/live-floor`, {
          headers: { Cookie: cookiePair, "If-None-Match": lfEtag },
        }),
        env,
      );
      expect(lf304.status).toBe(304);
    } finally {
      (globalThis as { caches?: unknown }).caches = origCaches;
    }
  });

  it("prefers Resend DKIM channel with RFC threading headers, falls back to Cloudflare on Resend failure, and suppresses orphan recovery notifications", async () => {
    const db = createTestD1();
    let resendShouldFail = false;
    let cfSendCount = 0;
    const resendPayloads: Array<{
      subject?: string;
      html?: string;
      reply_to?: string;
      headers?: Record<string, string>;
    }> = [];

    const env = makeEnv(db, {
      ALERT_EMAIL_API_KEY: "test-resend-primary-key",
      ALERT_EMAIL: {
        async send() {
          cfSendCount += 1;
          return { messageId: "cf_fallback_1" };
        },
      },
    });

    vi.stubGlobal(
      "fetch",
      vi.fn(async (_url, init) => {
        if (resendShouldFail) {
          return new Response("upstream error", { status: 502 });
        }
        const parsed = JSON.parse(String(init?.body ?? "{}"));
        resendPayloads.push(parsed);
        return new Response(JSON.stringify({ id: "re_ok_1" }), { status: 200 });
      }),
    );

    const settings = defaultAlertSettings(env);
    settings.enabled = true;
    settings.cooldownMinutes = 60;
    settings.notifyOnDegraded = false;
    settings.notifyOnRecovery = true;
    settings.email.enabled = true;
    settings.email.recipients = ["ops@example.com"];
    await saveAlertSettings(env, settings, "ops@example.com", "2026-12-22T02:00:00Z");

    // 1. Orphan recovery without a prior delivered open alert must be suppressed
    await dispatchIncidentTransitions(
      env,
      [
        {
          eventType: "incident_resolved",
          serviceId: "ppu-frps",
          serviceName: "医院内网算力隧道",
          tier: "p1",
          region: "hk",
          visibility: "private",
          severity: "minor",
          openedSeverity: "major",
          statusCode: 200,
          latencyMs: 120,
          summary: "已恢复正常",
          occurredAt: "2026-12-22T02:01:00Z",
        },
      ],
      "2026-12-22T02:01:00Z",
    );
    expect(resendPayloads).toHaveLength(0);
    expect(cfSendCount).toBe(0);

    // 2. Major incident_open delivers via Resend (NOT Cloudflare) with clean subject, DOCTYPE html, reply_to & References
    await dispatchIncidentTransitions(
      env,
      [
        {
          eventType: "incident_open",
          serviceId: "ppu-frps",
          serviceName: "医院内网算力隧道",
          tier: "p1",
          region: "hk",
          visibility: "private",
          severity: "major",
          statusCode: 0,
          latencyMs: 6000,
          summary: "连续 2 次探活未通过",
          occurredAt: "2026-12-22T02:05:00Z",
        },
      ],
      "2026-12-22T02:05:00Z",
    );
    expect(resendPayloads).toHaveLength(1);
    expect(cfSendCount).toBe(0);
    const openMail = resendPayloads[0]!;
    expect(openMail.subject).not.toContain("[告警]");
    expect(openMail.subject).toContain("状态通知：");
    expect(openMail.html).toContain("<!DOCTYPE html>");
    expect(openMail.reply_to).toBe(settings.email.fromAddress);
    const openRef = openMail.headers?.["References"];
    expect(openRef).toMatch(/^<opl-incident-ppu-frps-\d+@/);

    // 3. Paired recovery threads onto openRef via References + In-Reply-To and clears notified state
    await dispatchIncidentTransitions(
      env,
      [
        {
          eventType: "incident_resolved",
          serviceId: "ppu-frps",
          serviceName: "医院内网算力隧道",
          tier: "p1",
          region: "hk",
          visibility: "private",
          severity: "minor",
          openedSeverity: "major",
          statusCode: 200,
          latencyMs: 95,
          summary: "服务已恢复",
          occurredAt: "2026-12-22T02:10:00Z",
        },
      ],
      "2026-12-22T02:10:00Z",
    );
    expect(resendPayloads).toHaveLength(2);
    const recMail = resendPayloads[1]!;
    expect(recMail.subject).toMatch(/^Re: /);
    expect(recMail.headers?.["References"]).toBe(openRef);
    expect(recMail.headers?.["In-Reply-To"]).toBe(openRef);

    // 4. Flapping open+recovery inside the 60m cooldown window suppresses BOTH open AND orphan recovery
    await dispatchIncidentTransitions(
      env,
      [
        {
          eventType: "incident_open",
          serviceId: "ppu-frps",
          serviceName: "医院内网算力隧道",
          tier: "p1",
          region: "hk",
          visibility: "private",
          severity: "major",
          statusCode: 0,
          latencyMs: 6000,
          summary: "再次抖动",
          occurredAt: "2026-12-22T02:20:00Z",
        },
        {
          eventType: "incident_resolved",
          serviceId: "ppu-frps",
          serviceName: "医院内网算力隧道",
          tier: "p1",
          region: "hk",
          visibility: "private",
          severity: "minor",
          openedSeverity: "major",
          statusCode: 200,
          latencyMs: 80,
          summary: "再次恢复",
          occurredAt: "2026-12-22T02:25:00Z",
        },
      ],
      "2026-12-22T02:25:00Z",
    );
    expect(resendPayloads).toHaveLength(2);

    // 5. Resend 502 automatically falls back to Cloudflare ALERT_EMAIL binding
    resendShouldFail = true;
    const fbRes = await deliverLocalEmailChannel(env, settings, {
      eventType: "test",
      serviceId: null,
      title: "Fallback Check",
      subject: "Status Channel Check",
      bodyText: "Fallback test",
      bodyHtml: "<!DOCTYPE html><html><body>Fallback test</body></html>",
    });
    expect(fbRes.status).toBe("sent");
    expect(cfSendCount).toBe(1);
    expect(fbRes.detail).toContain("Cloudflare 回退");
  });

  it("ignores single-socket slow-client Send-Q backlog and honors resolveStreakRequired recovery hysteresis", async () => {
    const { HOST_MAP } = await import("../src/catalog.ts");
    const db = createTestD1();
    const prevHostSpec = HOST_MAP.get("opl-hub-hk");
    HOST_MAP.set("opl-hub-hk", {
      id: "opl-hub-hk",
      region: "hk",
      tier: "p1",
      dataSourceKey: "hkHostPush",
      dataSourceLabel: "HK Telemetry",
      title: "香港边缘中继主机",
      specTag: "2C2G",
      toggleLabel: "Details",
      thresholds: {
        memWarnMib: 400,
        diskWarnGib: 8,
        load15Warn: 1.4,
        sendqWarnBytes: 1_048_576,
        sendqStreakRequired: 2,
        sendqMinCongestedSockets: 2,
        resolveStreakRequired: 2,
      },
    });

    const makeSample = (ts: string, maxSendQBytes: number, congestedSockets: number) => ({
      hostId: "opl-hub-hk",
      region: "hk" as const,
      collectedAt: ts,
      verdict: "OK" as const,
      host: {
        load1: 0.1,
        load5: 0.1,
        load15: 0.1,
        memTotalMib: 2000,
        memAvailableMib: 1000,
        memUsedMib: 1000,
        diskFreeGib: 20,
        diskUsedPct: 40,
      },
      network: {
        iface: "eth0",
        rxBytes: 1_000_000,
        txBytes: 1_000_000,
        tcpOutSegs: 10_000,
        tcpRetransSegs: 10,
        maxSendQBytes,
        congestedSockets,
      },
    });

    try {
      // 1. Single slow client (congestedSockets=1) with 3 MiB Send-Q across 4 samples must NOT trigger
      for (let i = 0; i < 4; i += 1) {
        const ts = `2026-12-22T03:${String(i * 5).padStart(2, "0")}:00Z`;
        const r = await processHostNetworkTelemetry(db, "opl-hub-hk", "hk", makeSample(ts, 3_145_728, 1), ts);
        expect(r.transitions).toEqual([]);
        expect(r.payload.alerts?.["net:sendq_backlog"]).toBeUndefined();
      }

      // 2. Multi-socket congestion (congestedSockets=3) across 2 samples opens incident
      const c1 = await processHostNetworkTelemetry(
        db,
        "opl-hub-hk",
        "hk",
        makeSample("2026-12-22T03:20:00Z", 1_572_864, 3),
        "2026-12-22T03:20:00Z",
      );
      expect(c1.transitions).toEqual([]);
      const c2 = await processHostNetworkTelemetry(
        db,
        "opl-hub-hk",
        "hk",
        makeSample("2026-12-22T03:25:00Z", 1_572_864, 3),
        "2026-12-22T03:25:00Z",
      );
      expect(c2.transitions).toHaveLength(1);
      expect(c2.transitions[0]?.eventType).toBe("incident_open");

      // 3. First clean sample holds alert active (resolveStreak=1 < 2), preventing 5-minute flapping
      const rec1 = await processHostNetworkTelemetry(
        db,
        "opl-hub-hk",
        "hk",
        makeSample("2026-12-22T03:30:00Z", 0, 0),
        "2026-12-22T03:30:00Z",
      );
      expect(rec1.transitions).toEqual([]);
      expect(rec1.payload.alerts?.["net:sendq_backlog"]).toBeDefined();

      // 4. Second consecutive clean sample (resolveStreak=2 >= 2) resolves incident cleanly
      const rec2 = await processHostNetworkTelemetry(
        db,
        "opl-hub-hk",
        "hk",
        makeSample("2026-12-22T03:35:00Z", 0, 0),
        "2026-12-22T03:35:00Z",
      );
      expect(rec2.transitions).toHaveLength(1);
      expect(rec2.transitions[0]?.eventType).toBe("incident_resolved");
      expect(rec2.payload.alerts?.["net:sendq_backlog"]).toBeUndefined();
    } finally {
      if (prevHostSpec) HOST_MAP.set("opl-hub-hk", prevHostSpec);
      else HOST_MAP.delete("opl-hub-hk");
    }
  });

  it("enforces per-service minFailStreak, downgrades dl-prewarm to p2, and gates email via email.minTier", async () => {
    const { recordChecksAndIncidents, setKvCache } = await import("../src/storage.ts");
    const { SERVICE_MAP, SERVICES } = await import("../src/catalog.ts");
    const { processHostNetworkTelemetry } = await import("../src/collectors/host-network.ts");
    const { dispatchIncidentTransitions, saveAlertSettings, defaultAlertSettings } = await import("../src/alerts/dispatcher.ts");

    // 1. minFailStreak: 4 requires 4 consecutive failed probes before opening an incident
    const db = createTestD1();
    const targetSvc = SERVICES[0]!;
    const prevSvc = SERVICE_MAP.get(targetSvc.id);
    SERVICE_MAP.set(targetSvc.id, { ...targetSvc, minFailStreak: 4 });
    try {
      for (let i = 1; i <= 3; i += 1) {
        const ts = `2027-01-02T00:0${i}:00Z`;
        const trs = await recordChecksAndIncidents(
          db,
          [{ serviceId: targetSvc.id, checkedAt: ts, ok: false, state: "outage", statusCode: 0, latencyMs: 6000, detail: {} }],
          ts,
        );
        expect(trs).toEqual([]);
      }
      const trs4 = await recordChecksAndIncidents(
        db,
        [{ serviceId: targetSvc.id, checkedAt: "2027-01-02T00:04:00Z", ok: false, state: "outage", statusCode: 0, latencyMs: 6000, detail: {} }],
        "2027-01-02T00:04:00Z",
      );
      expect(trs4).toHaveLength(1);
      expect(trs4[0]?.summary).toContain("连续 4 次探活未通过");
    } finally {
      if (prevSvc) SERVICE_MAP.set(targetSvc.id, prevSvc);
      else SERVICE_MAP.delete(targetSvc.id);
    }

    // 2. dl-prewarm transition emits tier: "p2" (never p1 email noise; total failure opens immediately)
    const pwRes = await processHostNetworkTelemetry(
      db,
      "opl-hub-hk",
      "hk",
      {
        hostId: "opl-hub-hk",
        collectedAt: "2027-01-02T01:00:00Z",
        host: { eth0RxBytes: 1000, eth0TxBytes: 1000 },
        dlCache: {
          prewarm: { enabled: true, checkedTargets: 2, failedTargets: 2, lastError: "timeout", lastDurationMs: 1200 },
        },
        alerts: {},
      } as unknown as Parameters<typeof processHostNetworkTelemetry>[3],
      "2027-01-02T01:00:00Z",
    );
    const pwTr = pwRes.transitions.find((t) => t.serviceId === "dl-prewarm:opl-hub-hk");
    expect(pwTr?.tier).toBe("p2");

    // 3. email.minTier = "p0" blocks P1 emails while still sending P0 emails
    const resendPayloads: Array<Record<string, unknown>> = [];
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      if (url.includes("api.resend.com/emails")) {
        resendPayloads.push(JSON.parse(String(init?.body ?? "{}")));
        return new Response(JSON.stringify({ id: "re_test" }), { status: 200 });
      }
      return new Response("{}", { status: 200 });
    });
    const db2 = createTestD1();
    const env = {
      DB: db2,
      APP_ORIGIN: "https://status.example.test",
      ALERT_EMAIL_API_KEY: "re_dummy_key",
      ALERT_EMAIL_FROM: "alerts@example.test",
    } as unknown as Parameters<typeof dispatchIncidentTransitions>[0];
    const baseCfg = defaultAlertSettings(env);
    await saveAlertSettings(
      env,
      {
        ...baseCfg,
        enabled: true,
        minTier: "p1",
        email: { ...baseCfg.email, enabled: true, recipients: ["ops@example.test"], minTier: "p0" },
      },
      "ops@example.test",
      "2027-01-02T01:00:00Z",
    );
    await setKvCache(db2, "alert:dummy", { ok: true }, 60, Date.parse("2027-01-02T01:00:00Z"));
    try {
      await dispatchIncidentTransitions(
        env,
        [
          {
            eventType: "incident_open",
            serviceId: "ppu-frps",
            serviceName: "医院内网推理隧道",
            tier: "p1",
            region: "hk",
            visibility: "private",
            severity: "major",
            statusCode: 0,
            latencyMs: 6000,
            summary: "P1 should not email",
            occurredAt: "2027-01-02T01:05:00Z",
          },
        ],
        "2027-01-02T01:05:00Z",
      );
      expect(resendPayloads).toHaveLength(0);
      await dispatchIncidentTransitions(
        env,
        [
          {
            eventType: "incident_open",
            serviceId: "core-api",
            serviceName: "核心 API",
            tier: "p0",
            region: "sv",
            visibility: "public",
            severity: "major",
            statusCode: 503,
            latencyMs: 1200,
            summary: "P0 must email",
            occurredAt: "2027-01-02T01:06:00Z",
          },
        ],
        "2027-01-02T01:06:00Z",
      );
      expect(resendPayloads).toHaveLength(1);
    } finally {
      fetchSpy.mockRestore();
    }
  });
});
