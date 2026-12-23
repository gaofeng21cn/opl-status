import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  defaultAlertSettings,
  dispatchIncidentTransitions,
  saveAlertSettings,
} from "../src/alerts/dispatcher.ts";
import { GcsGenerationConflictError, GcsSqliteStore } from "../src/node/gcs-store.ts";
import { evaluateHomeInfraDeadman, persistTenantHomeInfraSnapshot } from "../src/routes/home-infra.ts";
import { getKvCache } from "../src/storage.ts";
import { ensureTenantSpace, getTenantVaultEntry, setTenantVaultEntry } from "../src/tenant/vault.ts";
import { createTestD1 } from "./d1-mock.ts";
import { makeEnv } from "./helpers.ts";

describe("Wave 5 Explicit State-Machine & Concurrent Persistence Regressions (SM-043, SM-055b)", () => {
  const tempDirs: string[] = [];

  afterEach(() => {
    vi.restoreAllMocks();
    for (const dir of tempDirs.splice(0)) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("enforces GCS ifGenerationMatch CAS, fences stale 412 writers, and retries transient debounced flush failures (SM-043)", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "opl-status-gcs-w5-"));
    tempDirs.push(tmpDir);
    const migrationsDir = path.resolve(process.cwd(), "migrations");

    let remoteBytes: Uint8Array | null = null;
    let remoteGen = 0;
    let failNextUploadTransient = false;
    const uploadUrls: string[] = [];

    const mockFetch: typeof fetch = async (input, init) => {
      const url = String(input);
      const method = (init?.method ?? "GET").toUpperCase();
      if (method === "GET" && url.includes("alt=media")) {
        if (!remoteBytes) {
          return new Response("Not Found", { status: 404 });
        }
        return new Response(remoteBytes.slice(), {
          status: 200,
          headers: { "x-goog-generation": String(remoteGen) },
        });
      }
      if (method === "POST" && url.includes("/upload/storage/v1/")) {
        uploadUrls.push(url);
        if (failNextUploadTransient) {
          return new Response("Bad Gateway", { status: 502 });
        }
        const parsed = new URL(url);
        const expected = parsed.searchParams.get("ifGenerationMatch");
        if (expected !== null && expected !== String(remoteGen)) {
          return new Response("Precondition Failed", { status: 412 });
        }
        const buf = await (init?.body as Blob).arrayBuffer();
        remoteBytes = new Uint8Array(buf);
        remoteGen += 101;
        return new Response(JSON.stringify({ generation: String(remoteGen) }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }
      throw new Error(`Unexpected fetch URL: ${method} ${url}`);
    };

    const storeA = new GcsSqliteStore({
      bucket: "status-bucket",
      objectName: "state/opl-status.db",
      localPath: path.join(tmpDir, "a.db"),
      migrationsDir,
      fetchFn: mockFetch,
      tokenProvider: async () => "tok-a",
      debounceMs: 30,
      maxWaitMs: 90,
    });
    expect(await storeA.restoreOnBoot()).toBe("fresh");
    expect(storeA.getRemoteGeneration()).toBe("0");

    const dbA = storeA.openDatabase();

    // Transient 502 during debounced flush must keep dirty=true AND schedule exponential retry timer
    failNextUploadTransient = true;
    await dbA.prepare(`INSERT INTO kv_cache (cache_key, value_json, expires_at) VALUES ('k1', '{"v":1}', '2099-01-01T00:00:00Z')`).run();
    await vi.waitFor(
      () => {
        expect(uploadUrls.length).toBeGreaterThanOrEqual(1);
        expect(storeA.isDirty()).toBe(true);
        expect(storeA.hasScheduledRetry()).toBe(true);
      },
      { timeout: 2000, interval: 15 },
    );
    failNextUploadTransient = false;

    // Wait for automatic backoff retry to converge dirty -> false and capture generation 101
    await vi.waitFor(
      () => {
        expect(storeA.isDirty()).toBe(false);
        expect(storeA.getRemoteGeneration()).toBe("101");
      },
      { timeout: 2000, interval: 25 },
    );
    expect(uploadUrls[0]).toContain("ifGenerationMatch=0");

    // Second instance B boots from generation 101 and advances remote generation to 202
    const storeB = new GcsSqliteStore({
      bucket: "status-bucket",
      objectName: "state/opl-status.db",
      localPath: path.join(tmpDir, "b.db"),
      migrationsDir,
      fetchFn: mockFetch,
      tokenProvider: async () => "tok-b",
      debounceMs: 5000,
    });
    expect(await storeB.restoreOnBoot()).toBe("restored");
    expect(storeB.getRemoteGeneration()).toBe("101");
    const dbB = storeB.openDatabase();
    await dbB.prepare(`INSERT INTO kv_cache (cache_key, value_json, expires_at) VALUES ('k2', '{"v":2}', '2099-01-01T00:00:00Z')`).run();
    await storeB.flushNow("force");
    expect(storeB.getRemoteGeneration()).toBe("202");

    // Stale instance A attempting to flush against generation 101 receives HTTP 412 and fences itself instead of clobbering B's k2 write
    await dbA.prepare(`INSERT INTO kv_cache (cache_key, value_json, expires_at) VALUES ('stale_a', '{"v":9}', '2099-01-01T00:00:00Z')`).run();
    await expect(storeA.flushNow("manual")).rejects.toBeInstanceOf(GcsGenerationConflictError);
    expect(storeA.isFenced()).toBe(true);
    expect(storeA.hasScheduledRetry()).toBe(false);

    storeA.close();
    storeB.close();
  });

  it("advances incident cooldown and deadman watermarks only after delivery succeeds, and never pollutes vault read-cache on failed DB writes (SM-055b)", async () => {
    const db = createTestD1();
    const env = makeEnv(db, {
      ALERT_EMAIL_API_KEY: "resend-key",
    });

    const settings = defaultAlertSettings(env);
    settings.enabled = true;
    settings.email.enabled = true;
    settings.email.recipients = ["ops@example.com"];
    settings.oplLinkPush.enabled = false;
    settings.webhook.enabled = false;
    await saveAlertSettings(env, settings, "admin@example.com", "2026-12-11T02:00:00Z");

    // 1. Failed Resend HTTP 500 must NOT persist cooldown watermark, allowing next tick to deliver
    let emailStatus = 500;
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response(JSON.stringify({ id: "mail_1" }), { status: emailStatus })),
    );

    const transition = {
      eventType: "incident_open" as const,
      serviceId: "core-api",
      serviceName: "Core API",
      tier: "p0" as const,
      region: "sv" as const,
      visibility: "public" as const,
      severity: "major" as const,
      statusCode: 503,
      latencyMs: 500,
      summary: "Upstream timeout",
      occurredAt: "2026-12-11T02:01:00Z",
    };

    await dispatchIncidentTransitions(env, [transition], "2026-12-11T02:01:00Z");
    const cooledAfterFailure = await getKvCache(
      db,
      "alert:cooldown:core-api:incident_open",
      "2026-12-11T02:01:05Z",
    );
    expect(cooledAfterFailure).toBeNull();

    emailStatus = 200;
    await dispatchIncidentTransitions(env, [transition], "2026-12-11T02:02:00Z");
    const cooledAfterSuccess = await getKvCache<{ sentAt: string }>(
      db,
      "alert:cooldown:core-api:incident_open",
      "2026-12-11T02:02:05Z",
    );
    expect(cooledAfterSuccess?.sentAt).toBe("2026-12-11T02:02:00Z");

    // 2. Deadman alert delivery failure must keep status != "stale" so next cron cycle retries
    const space = await ensureTenantSpace(
      env,
      {
        tenantSub: "sub_w5",
        tenantEmail: "owner@example.com",
        staleThresholdMinutes: 10,
        alertsEnabled: true,
      },
      "2026-12-11T01:00:00Z",
    );
    await persistTenantHomeInfraSnapshot(
      env,
      { tenantSub: "sub_w5", tenantEmail: "owner@example.com", space },
      {
        collectorHost: "pve-home",
        collectedAt: "2026-12-11T01:00:00Z",
        localNodes: [{ id: "n1", name: "Node 1", category: "pve", ip: "192.0.2.2", ok: true, state: "operational", latencyMs: 1, summary: "ok" }],
        sites: [],
        backups: [],
      },
      Date.parse("2026-12-11T01:00:00Z"),
      { skipAlertDispatch: true },
    );

    emailStatus = 502;
    await evaluateHomeInfraDeadman(env, "2026-12-11T01:25:00Z");
    const dmFailed = await getTenantVaultEntry<{ status: string }>(
      env,
      "sub_w5",
      "home_infra:deadman",
      "2026-12-11T01:25:01Z",
    );
    expect(dmFailed?.status).toBe("ok");

    emailStatus = 200;
    await evaluateHomeInfraDeadman(env, "2026-12-11T01:26:00Z");
    const dmSucceeded = await getTenantVaultEntry<{ status: string }>(
      env,
      "sub_w5",
      "home_infra:deadman",
      "2026-12-11T01:26:01Z",
    );
    expect(dmSucceeded?.status).toBe("stale");

    // 3. Non-quota DB failure during setTenantVaultEntry must NOT leave unpersisted value in readCache
    await setTenantVaultEntry(env, "sub_w5", "custom_cfg", { rev: 1 }, 3600, Date.parse("2026-12-11T02:00:00Z"));
    const origPrepare = db.prepare.bind(db);
    let rejectNextInsert = true;
    vi.spyOn(db, "prepare").mockImplementation((sql: string) => {
      if (rejectNextInsert && sql.includes("INSERT INTO tenant_vault_entries")) {
        rejectNextInsert = false;
        throw new Error("SQLITE_IOERR: disk I/O error");
      }
      return origPrepare(sql);
    });

    await expect(
      setTenantVaultEntry(env, "sub_w5", "custom_cfg", { rev: 2 }, 3600, Date.parse("2026-12-11T02:00:05Z")),
    ).rejects.toThrow("SQLITE_IOERR");

    const readAfterFailedWrite = await getTenantVaultEntry<{ rev: number }>(
      env,
      "sub_w5",
      "custom_cfg",
      "2026-12-11T02:00:06Z",
    );
    expect(readAfterFailedWrite?.rev).toBe(1);
  });

  it("fires onFenced monotonically once and returns 503 on /api/health and mutating routes so fenced Cloud Run writers never stay zombie-healthy (SM-043b)", async () => {
    const { EventEmitter } = await import("node:events");
    const { buildNodeEnv, createNodeRequestHandler } = await import("../src/node/server.ts");

    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "opl-status-fenced-srv-"));
    tempDirs.push(tmpDir);
    const migrationsDir = path.resolve(process.cwd(), "migrations");

    let remoteGen = 0;
    let remoteBytes: Uint8Array | null = null;
    const fencedEvents: Array<string | null> = [];

    const mockFetch: typeof fetch = async (input, init) => {
      const url = String(input);
      const method = (init?.method ?? "GET").toUpperCase();
      if (method === "GET" && url.includes("alt=media")) {
        if (!remoteBytes) return new Response("Not Found", { status: 404 });
        return new Response(remoteBytes.slice(), {
          status: 200,
          headers: { "x-goog-generation": String(remoteGen) },
        });
      }
      if (method === "POST" && url.includes("/upload/storage/v1/")) {
        const expected = new URL(url).searchParams.get("ifGenerationMatch");
        if (expected !== null && expected !== String(remoteGen)) {
          return new Response("Precondition Failed", { status: 412 });
        }
        const buf = await (init?.body as Blob).arrayBuffer();
        remoteBytes = new Uint8Array(buf);
        remoteGen += 101;
        return new Response(JSON.stringify({ generation: String(remoteGen) }), { status: 200 });
      }
      throw new Error(`Unexpected URL: ${method} ${url}`);
    };

    const store = new GcsSqliteStore({
      bucket: "status-bucket",
      objectName: "state/opl-status.db",
      localPath: path.join(tmpDir, "srv.db"),
      migrationsDir,
      fetchFn: mockFetch,
      tokenProvider: async () => "tok-srv",
      debounceMs: 5000,
      onFenced: (err) => {
        fencedEvents.push(err.expectedGeneration);
      },
    });
    expect(await store.restoreOnBoot()).toBe("fresh");
    const db = store.openDatabase();
    await db
      .prepare(`INSERT INTO kv_cache (cache_key, value_json, expires_at) VALUES ('boot', '{"ok":1}', '2099-01-01T00:00:00Z')`)
      .run();
    await store.flushNow("force");
    expect(store.getRemoteGeneration()).toBe("101");

    const env = buildNodeEnv(db, {
      SESSION_SECRET: "test-session-secret-32chars-minimum!!",
      INGEST_TOKEN: "test-ingest-token",
      CRON_SECRET: "test-cron-secret",
      STATE_GCS_BUCKET: "status-bucket",
      RUNTIME_KIND: "gcp-cloud-run",
    });
    const handler = createNodeRequestHandler(env, store);

    const invokeNodeHandler = async (method: string, urlPath: string, headers: Record<string, string> = {}, bodyText?: string) => {
      const req = Object.assign(new EventEmitter(), {
        method,
        url: urlPath,
        headers: { host: "status.example.test", ...headers },
      });
      const resHeaders = new Map<string, string | string[]>();
      const chunks: Buffer[] = [];
      const res = {
        statusCode: 200,
        headersSent: false,
        setHeader(k: string, v: string | string[]) {
          resHeaders.set(k.toLowerCase(), v);
        },
        end(chunk?: Buffer | string) {
          this.headersSent = true;
          if (chunk !== undefined) {
            chunks.push(typeof chunk === "string" ? Buffer.from(chunk) : chunk);
          }
        },
      };
      const runPromise = handler(req as never, res as never);
      queueMicrotask(() => {
        if (bodyText !== undefined) req.emit("data", Buffer.from(bodyText));
        req.emit("end");
      });
      await runPromise;
      return {
        status: res.statusCode,
        headers: resHeaders,
        body: Buffer.concat(chunks).toString("utf8"),
      };
    };

    try {
      const okHealth = await invokeNodeHandler("GET", "/api/health");
      expect(okHealth.status).toBe(200);

      // Simulate old draining revision SIGTERM advancing remoteGen behind our back (101 -> 102)
      remoteGen = 102;
      await db
        .prepare(`INSERT INTO kv_cache (cache_key, value_json, expires_at) VALUES ('stale_write', '{"ok":2}', '2099-01-01T00:00:00Z')`)
        .run();
      await expect(store.flushNow("manual")).rejects.toBeInstanceOf(GcsGenerationConflictError);
      // Second late flush attempt must NOT fire onFenced twice (SM-R1 terminal monotonicity)
      await expect(store.flushNow("cron")).rejects.toBeInstanceOf(GcsGenerationConflictError);
      expect(fencedEvents).toEqual(["101"]);

      // Fenced server immediately fails /api/health and mutating endpoints with 503 + Retry-After
      const fencedHealth = await invokeNodeHandler("GET", "/api/health");
      expect(fencedHealth.status).toBe(503);
      expect(fencedHealth.headers.get("retry-after")).toBe("2");
      const healthBody = JSON.parse(fencedHealth.body) as { ok: boolean; fenced: boolean };
      expect(healthBody.ok).toBe(false);
      expect(healthBody.fenced).toBe(true);

      const fencedCron = await invokeNodeHandler("POST", "/internal/cron", {
        authorization: "Bearer test-cron-secret",
      });
      expect(fencedCron.status).toBe(503);

      const fencedIngest = await invokeNodeHandler(
        "POST",
        "/api/ingest/home-infra",
        { "content-type": "application/json" },
        JSON.stringify({ collectorHost: "ctrl-ha", collectedAt: "2026-12-13T08:00:00Z", localNodes: [], sites: [] }),
      );
      expect(fencedIngest.status).toBe(503);
    } finally {
      store.close();
    }
  });

  it("pre-flushes GCS before /internal/cron self-probe, leaves zero trailing dirty timer after daily backup, coalesces concurrent ingest commits, and rejects mid-commit fenced mutations with 503 (SM-043c)", async () => {
    const { EventEmitter } = await import("node:events");
    const { buildNodeEnv, createNodeRequestHandler } = await import("../src/node/server.ts");

    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "opl-status-cron-order-"));
    tempDirs.push(tmpDir);
    const migrationsDir = path.resolve(process.cwd(), "migrations");

    let remoteGen = 0;
    let remoteBytes: Uint8Array | null = null;
    let stateUpdatedAtIso = "2026-12-13T01:00:00Z";
    let gcsStateUploadCount = 0;
    let forceFenceOnNextUpload = false;

    const gcsFetch: typeof fetch = async (input, init) => {
      const url = String(input);
      const method = (init?.method ?? "GET").toUpperCase();
      if (url.includes("metadata.google.internal")) {
        return new Response(JSON.stringify({ access_token: "meta-tok", expires_in: 3600 }), { status: 200 });
      }
      if (method === "GET" && url.includes("alt=media")) {
        if (!remoteBytes) return new Response("Not Found", { status: 404 });
        return new Response(remoteBytes.slice(), {
          status: 200,
          headers: { "x-goog-generation": String(remoteGen) },
        });
      }
      if (method === "POST" && url.includes("/upload/storage/v1/")) {
        const parsed = new URL(url);
        const objName = parsed.searchParams.get("name") ?? "";
        const expected = parsed.searchParams.get("ifGenerationMatch");
        if (objName === "state/opl-status.db") {
          if (forceFenceOnNextUpload || (expected !== null && expected !== String(remoteGen))) {
            return new Response("Precondition Failed", { status: 412 });
          }
          const buf = await (init?.body as Blob).arrayBuffer();
          remoteBytes = new Uint8Array(buf);
          remoteGen += 101;
          gcsStateUploadCount += 1;
          stateUpdatedAtIso = new Date().toISOString();
          return new Response(JSON.stringify({ generation: String(remoteGen) }), { status: 200 });
        }
        return new Response(JSON.stringify({ generation: "999" }), { status: 200 });
      }
      if (method === "GET" && url.includes("/storage/v1/b/status-bucket/o/state%2Fopl-status.db")) {
        return new Response(
          JSON.stringify({
            name: "state/opl-status.db",
            size: String(remoteBytes?.byteLength ?? 4096),
            updated: stateUpdatedAtIso,
            generation: String(remoteGen),
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      if (method === "GET" && url.includes("/storage/v1/b/backup-bucket/o")) {
        return new Response(
          JSON.stringify({
            items: [{ name: "hk-hub/snap.tar.zst", size: "1024", updated: new Date().toISOString() }],
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      if (method === "GET" && url.includes("compute.googleapis.com")) {
        return new Response(
          JSON.stringify({
            items: [{ name: "runner-spot-1", status: "RUNNING", machineType: "zones/us-west1-b/machineTypes/e2-medium" }],
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      return new Response(JSON.stringify({ ok: true }), { status: 200, headers: { "Content-Type": "application/json" } });
    };

    vi.stubGlobal("fetch", gcsFetch);

    const store = new GcsSqliteStore({
      bucket: "status-bucket",
      objectName: "state/opl-status.db",
      localPath: path.join(tmpDir, "cron.db"),
      migrationsDir,
      fetchFn: gcsFetch,
      tokenProvider: async () => "tok-cron",
      debounceMs: 5000,
    });
    expect(await store.restoreOnBoot()).toBe("fresh");
    const db = store.openDatabase();
    const env = buildNodeEnv(db, {
      SESSION_SECRET: "test-session-secret-32chars-minimum!!",
      INGEST_TOKEN: "test-ingest-token",
      CRON_SECRET: "test-cron-secret",
      STATE_GCS_BUCKET: "status-bucket",
      GCP_BACKUP_BUCKET: "backup-bucket",
      GCP_PROJECT_ID: "demo-proj",
      GCP_COMPUTE_ZONE: "us-west1-b",
      GCP_USE_METADATA_AUTH: "true",
      RUNTIME_KIND: "gcp-cloud-run",
    });
    const handler = createNodeRequestHandler(env, store);

    const invokeNodeHandler = async (method: string, urlPath: string, headers: Record<string, string> = {}, bodyText?: string) => {
      const req = Object.assign(new EventEmitter(), {
        method,
        url: urlPath,
        headers: { host: "status.example.test", ...headers },
      });
      const resHeaders = new Map<string, string | string[]>();
      const chunks: Buffer[] = [];
      const res = {
        statusCode: 200,
        headersSent: false,
        setHeader(k: string, v: string | string[]) {
          resHeaders.set(k.toLowerCase(), v);
        },
        end(chunk?: Buffer | string) {
          this.headersSent = true;
          if (chunk !== undefined) {
            chunks.push(typeof chunk === "string" ? Buffer.from(chunk) : chunk);
          }
        },
      };
      const runPromise = handler(req as never, res as never);
      queueMicrotask(() => {
        if (bodyText !== undefined) req.emit("data", Buffer.from(bodyText));
        req.emit("end");
      });
      await runPromise;
      return {
        status: res.statusCode,
        headers: resHeaders,
        body: Buffer.concat(chunks).toString("utf8"),
      };
    };

    try {
      const cronResp = await invokeNodeHandler("POST", "/internal/cron", {
        authorization: "Bearer test-cron-secret",
      });
      expect(cronResp.status).toBe(200);
      expect(store.isDirty()).toBe(false);
      expect(store.hasScheduledRetry()).toBe(false);

      const selfCheck = await db
        .prepare(`SELECT ok, state FROM service_latest WHERE service_id = 'gcp-status-cloudrun'`)
        .first<{ ok: number; state: string }>();
      if (selfCheck) {
        expect(selfCheck.ok).toBe(1);
        expect(selfCheck.state).toBe("operational");
      }

      const uploadsBeforeIngest = gcsStateUploadCount;
      const makeHostPush = (hostId: string) =>
        invokeNodeHandler(
          "POST",
          "/api/ingest/host",
          {
            authorization: "Bearer test-ingest-token",
            "content-type": "application/json",
          },
          JSON.stringify({
            hostId,
            region: "sv",
            host: {
              load1: 0.4,
              load5: 0.3,
              load15: 0.2,
              memTotalMib: 4096,
              memAvailableMib: 2048,
              memUsedMib: 2048,
              diskFreeGib: 40,
              diskUsedPct: 30,
            },
          }),
        );
      const [ing1, ing2] = await Promise.all([makeHostPush("opl-gateway-sv"), makeHostPush("opl-hub-hk")]);
      expect(ing1.status).toBe(200);
      expect(ing2.status).toBe(200);
      expect(store.isDirty()).toBe(false);
      expect(gcsStateUploadCount - uploadsBeforeIngest).toBe(1);

      forceFenceOnNextUpload = true;
      const fencedCommit = await makeHostPush("opl-gateway-sv");
      expect(fencedCommit.status).toBe(503);
      expect(fencedCommit.headers.get("retry-after")).toBe("2");
      expect(store.isFenced()).toBe(true);
    } finally {
      store.close();
    }
  });

  it("mirrors shared-space creation, ACL updates, collector retirement, and host ingest to Standby D1 so Edge failover never resurrects ghost collectors (SM-055c)", async () => {
    const { handleHttpRequest } = await import("../src/api.ts");
    const { sha256Hex, signPayload } = await import("../src/auth/oidc.ts");
    const { handleWorkerFetch } = await import("../src/worker.ts");

    const primaryDb = createTestD1();
    const standbyDb = createTestD1();
    const sharedSecrets = {
      SESSION_SECRET: "dual-cloud-mirror-session-secret-32chars!",
      TENANT_VAULT_KEY: "dual-cloud-mirror-vault-secret-32chars!!",
      INGEST_TOKEN: "dual-cloud-host-ingest-token",
      PRIMARY_ORIGIN: "https://primary.example.test",
      PRIMARY_HANDLE_AUTH: "true",
    };
    const primaryEnv = makeEnv(primaryDb, sharedSecrets);
    const workerEnv = makeEnv(standbyDb, sharedSecrets);

    const sid = "sid-mirror-admin";
    const sidHash = await sha256Hex(sid);
    const nowIso = new Date().toISOString();
    const expSec = Math.floor(Date.now() / 1000) + 3600;
    const expIso = new Date(expSec * 1000).toISOString();
    for (const targetDb of [primaryDb, standbyDb]) {
      await targetDb
        .prepare(
          `INSERT INTO sessions (session_hash, sub, email, name, role, notification_email, notification_email_verified, oidc_access_token, created_at, expires_at)
           VALUES (?1, '1', 'pi@lab.example.org', 'Lab PI', 'admin', 'pi@lab.example.org', 1, null, ?2, ?3)`,
        )
        .bind(sidHash, nowIso, expIso)
        .run();
    }
    const signedSid = await signPayload(
      sharedSecrets.SESSION_SECRET,
      JSON.stringify({
        v: 1,
        sid,
        sub: "1",
        email: "pi@lab.example.org",
        name: "Lab PI",
        role: "admin",
        notificationEmail: "pi@lab.example.org",
        notificationEmailVerified: true,
        exp: expSec,
        d1Persisted: true,
      }),
    );
    const adminCookie = `opl_status_sid=${encodeURIComponent(signedSid)}`;

    let primaryFenced = false;
    vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
      const reqUrl = String(input);
      if (reqUrl.startsWith("https://primary.example.test")) {
        if (primaryFenced) {
          return new Response(JSON.stringify({ error: "gcs_writer_fenced_recycling" }), {
            status: 503,
            headers: { "Content-Type": "application/json" },
          });
        }
        const rewritten = reqUrl.replace("https://primary.example.test", primaryEnv.APP_ORIGIN);
        return handleHttpRequest(new Request(rewritten, init), primaryEnv);
      }
      throw new Error(`Unexpected external fetch in worker mirror test: ${reqUrl}`);
    });

    const callThroughEdge = async (pathName: string, init: RequestInit = {}) => {
      const bgTasks: Promise<unknown>[] = [];
      const ctx = {
        waitUntil(p: Promise<unknown>) {
          bgTasks.push(p);
        },
        passThroughOnException() {},
      } as unknown as ExecutionContext;
      const resp = await handleWorkerFetch(new Request(`${workerEnv.APP_ORIGIN}${pathName}`, init), workerEnv, ctx);
      await Promise.all(bgTasks);
      return resp;
    };

    const createResp = await callThroughEdge("/api/spaces", {
      method: "POST",
      headers: { Origin: workerEnv.APP_ORIGIN, Cookie: adminCookie, "Content-Type": "application/json" },
      body: JSON.stringify({
        slug: "lab-compute",
        name: "课题组计算资源",
        visibilityMode: "internal_members",
        viewerDomains: ["lab.example.org"],
        hideIpForViewers: true,
      }),
    });
    expect(createResp.status).toBe(201);
    expect(createResp.headers.get("X-OPL-Backend")).toBe("primary");

    const updateResp = await callThroughEdge("/api/spaces/lab-compute", {
      method: "PUT",
      headers: { Origin: workerEnv.APP_ORIGIN, Cookie: adminCookie, "Content-Type": "application/json" },
      body: JSON.stringify({ hideIpForViewers: false }),
    });
    expect(updateResp.status).toBe(200);

    const tokResp = await callThroughEdge("/api/spaces/lab-compute/tokens", {
      method: "POST",
      headers: { Origin: workerEnv.APP_ORIGIN, Cookie: adminCookie, "Content-Type": "application/json" },
      body: JSON.stringify({ label: "cluster-probe" }),
    });
    const { token } = (await tokResp.json()) as { token: string };

    for (const [host, ip] of [
      ["gpu-old", "192.0.2.11"],
      ["gpu-live", "192.0.2.12"],
    ] as const) {
      const ing = await callThroughEdge("/api/ingest/home-infra", {
        method: "POST",
        headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
        body: JSON.stringify({
          collectorHost: host,
          collectedAt: nowIso,
          localNodes: [{ id: host, name: host, category: "pve", ip, ok: true, state: "operational", summary: "OK" }],
          sites: [],
          backups: [],
          pveHosts: [{ id: host, nodeId: host, hostName: host, displayName: host, roleLabel: "GPU", ip, ok: true, state: "operational", load1: 1, load5: 1, load15: 1, memAvailMib: 1000, memTotalMib: 2000, diskUsedPct: 20 }],
        }),
      });
      expect(ing.status).toBe(200);
    }

    const delCollector = await callThroughEdge("/api/spaces/lab-compute/collectors?host=gpu-old", {
      method: "DELETE",
      headers: { Origin: workerEnv.APP_ORIGIN, Cookie: adminCookie },
    });
    expect(delCollector.status).toBe(200);

    const hostIngest = await callThroughEdge("/api/ingest/host", {
      method: "POST",
      headers: { Authorization: `Bearer ${sharedSecrets.INGEST_TOKEN}`, "Content-Type": "application/json" },
      body: JSON.stringify({
        hostId: "opl-gateway-sv",
        region: "sv",
        host: { load1: 0.2, load5: 0.2, load15: 0.2, memTotalMib: 4096, memAvailableMib: 3000, memUsedMib: 1096, diskFreeGib: 50, diskUsedPct: 25 },
      }),
    });
    expect(hostIngest.status).toBe(200);

    primaryFenced = true;
    const failoverSpaceResp = await callThroughEdge("/api/spaces/lab-compute", {
      method: "GET",
      headers: { Cookie: adminCookie },
    });
    expect(failoverSpaceResp.status).toBe(200);
    expect(failoverSpaceResp.headers.get("X-OPL-Backend")).toBe("fallback");
    const failoverData = (await failoverSpaceResp.json()) as {
      spaceView: {
        sharedSpace?: { hideIpForViewers: boolean };
        snapshot?: { pveHosts?: Array<{ hostName: string }> };
      };
    };
    expect(failoverData.spaceView.sharedSpace?.hideIpForViewers).toBe(false);
    expect(failoverData.spaceView.snapshot?.pveHosts?.map((h) => h.hostName)).toEqual(["gpu-live"]);
  });

  it("recovers remoteGeneration via MD5 verification after upload timeout, preserves concurrent writes, and still fences real remote overwrites", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "opl-status-gcs-timeout-heal-"));
    tempDirs.push(tmpDir);
    const migrationsDir = path.resolve(process.cwd(), "migrations");

    let remoteBytes: Uint8Array | null = null;
    let remoteGen = 0;
    let remoteMd5 = "";
    let mode: "ok" | "timeout_commit" | "timeout_other_writer" = "ok";
    const seenMatches: Array<string | null> = [];

    const mockFetch: typeof fetch = async (input, init) => {
      const url = String(input);
      const method = (init?.method ?? "GET").toUpperCase();
      if (method === "GET" && url.includes("alt=media")) {
        if (!remoteBytes) return new Response("Not Found", { status: 404 });
        return new Response(remoteBytes.slice(), {
          status: 200,
          headers: { "x-goog-generation": String(remoteGen) },
        });
      }
      if (method === "GET" && url.includes("fields=generation")) {
        return new Response(
          JSON.stringify({ generation: String(remoteGen), md5Hash: remoteMd5 }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      if (method === "POST" && url.includes("/upload/storage/v1/")) {
        const expected = new URL(url).searchParams.get("ifGenerationMatch");
        seenMatches.push(expected);
        if (expected !== null && expected !== String(remoteGen)) {
          return new Response("Precondition Failed", { status: 412 });
        }
        const buf = new Uint8Array(await (init?.body as Blob).arrayBuffer());
        if (mode === "timeout_commit") {
          mode = "ok";
          remoteBytes = buf;
          remoteGen += 101;
          remoteMd5 = crypto.createHash("md5").update(buf).digest("base64");
          throw new DOMException("The operation was aborted due to timeout", "TimeoutError");
        }
        if (mode === "timeout_other_writer") {
          mode = "ok";
          remoteBytes = new Uint8Array([1, 2, 3, 4]);
          remoteGen += 202;
          remoteMd5 = crypto.createHash("md5").update(remoteBytes).digest("base64");
          throw new DOMException("The operation was aborted due to timeout", "TimeoutError");
        }
        remoteBytes = buf;
        remoteGen += 101;
        remoteMd5 = crypto.createHash("md5").update(buf).digest("base64");
        return new Response(JSON.stringify({ generation: String(remoteGen) }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }
      throw new Error(`Unexpected URL: ${method} ${url}`);
    };

    const store = new GcsSqliteStore({
      bucket: "status-bucket",
      objectName: "state/opl-status.db",
      localPath: path.join(tmpDir, "heal.db"),
      migrationsDir,
      fetchFn: mockFetch,
      tokenProvider: async () => "tok-heal",
      debounceMs: 5000,
    });

    try {
      expect(await store.restoreOnBoot()).toBe("fresh");
      const db = store.openDatabase();

      // Case 1: Upload times out locally after GCS committed our bytes -> MD5 matches -> self-heals generation without fencing
      mode = "timeout_commit";
      await db.prepare(`INSERT INTO kv_cache (cache_key, value_json, expires_at) VALUES ('t1', '{"v":1}', '2099-01-01T00:00:00Z')`).run();
      await expect(store.flushNow("cron")).resolves.toBe(true);
      expect(store.getRemoteGeneration()).toBe("101");
      expect(store.isFenced()).toBe(false);
      expect(store.isDirty()).toBe(false);

      // Next flush uses healed generation 101 seamlessly
      await db.prepare(`INSERT INTO kv_cache (cache_key, value_json, expires_at) VALUES ('t2', '{"v":2}', '2099-01-01T00:00:00Z')`).run();
      await expect(store.flushNow("manual")).resolves.toBe(true);
      expect(store.getRemoteGeneration()).toBe("202");
      expect(seenMatches).toEqual(["0", "101"]);

      // Case 2: Concurrent write occurs while upload times out after GCS commit -> generation heals AND dirty stays true
      await db.prepare(`INSERT INTO kv_cache (cache_key, value_json, expires_at) VALUES ('t3', '{"v":3}', '2099-01-01T00:00:00Z')`).run();
      const origUpload = mockFetch;
      const concurrentStore = new GcsSqliteStore({
        bucket: "status-bucket",
        objectName: "state/opl-status.db",
        localPath: path.join(tmpDir, "concurrent.db"),
        migrationsDir,
        tokenProvider: async () => "tok-c",
        debounceMs: 5000,
        fetchFn: async (input, init) => {
          const url = String(input);
          if ((init?.method ?? "GET").toUpperCase() === "POST" && url.includes("/upload/")) {
            // Simulate concurrent DB write during in-flight upload that later times out
            await concurrentDb
              .prepare(`INSERT INTO kv_cache (cache_key, value_json, expires_at) VALUES ('during_upload', '{"v":4}', '2099-01-01T00:00:00Z')`)
              .run();
            mode = "timeout_commit";
          }
          return origUpload(input, init);
        },
      });
      expect(await concurrentStore.restoreOnBoot()).toBe("restored");
      const concurrentDb = concurrentStore.openDatabase();
      await concurrentDb
        .prepare(`INSERT INTO kv_cache (cache_key, value_json, expires_at) VALUES ('before_upload', '{"v":3}', '2099-01-01T00:00:00Z')`)
        .run();
      await expect(concurrentStore.flushNow("cron")).resolves.toBe(true);
      expect(concurrentStore.getRemoteGeneration()).toBe("303");
      expect(concurrentStore.isDirty()).toBe(true);
      concurrentStore.close();

      // Case 3: Upload times out AND a different remote writer actually overwrote GCS -> MD5 mismatches -> next flush hits 412 fence
      mode = "timeout_other_writer";
      // Re-sync store from 303 first
      const storeFence = new GcsSqliteStore({
        bucket: "status-bucket",
        objectName: "state/opl-status.db",
        localPath: path.join(tmpDir, "fence.db"),
        migrationsDir,
        fetchFn: mockFetch,
        tokenProvider: async () => "tok-f",
        debounceMs: 5000,
      });
      expect(await storeFence.restoreOnBoot()).toBe("restored");
      const dbFence = storeFence.openDatabase();
      await dbFence.prepare(`INSERT INTO kv_cache (cache_key, value_json, expires_at) VALUES ('t5', '{"v":5}', '2099-01-01T00:00:00Z')`).run();
      await expect(storeFence.flushNow("cron")).rejects.toThrow("aborted due to timeout");
      expect(storeFence.isFenced()).toBe(false);
      expect(storeFence.getRemoteGeneration()).toBe("303");
      await expect(storeFence.flushNow("manual")).rejects.toBeInstanceOf(GcsGenerationConflictError);
      expect(storeFence.isFenced()).toBe(true);
      storeFence.close();
    } finally {
      store.close();
    }
  });
});
