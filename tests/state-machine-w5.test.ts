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
          failNextUploadTransient = false;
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
    await new Promise((r) => setTimeout(r, 55));
    expect(storeA.isDirty()).toBe(true);
    expect(storeA.hasScheduledRetry()).toBe(true);

    // Wait for automatic backoff retry to converge dirty -> false and capture generation 101
    await new Promise((r) => setTimeout(r, 120));
    expect(storeA.isDirty()).toBe(false);
    expect(storeA.getRemoteGeneration()).toBe("101");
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
        localNodes: [{ id: "n1", name: "Node 1", category: "pve", ip: "10.0.0.2", ok: true, state: "operational", latencyMs: 1, summary: "ok" }],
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
        JSON.stringify({ collectorHost: "ops-mgt-ha", collectedAt: "2026-12-13T08:00:00Z", localNodes: [], sites: [] }),
      );
      expect(fencedIngest.status).toBe(503);
    } finally {
      store.close();
    }
  });
});
