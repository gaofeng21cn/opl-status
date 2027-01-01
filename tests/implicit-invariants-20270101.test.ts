import { describe, expect, it, vi } from "vitest";
import { defaultAlertSettings, dispatchIncidentTransitions, saveAlertSettings } from "../src/alerts/dispatcher.ts";
import { processHostNetworkTelemetry } from "../src/collectors/host-network.ts";
import { mergeCanonicalV3Nodes } from "../src/routes/autocast-formatters.ts";
import { evaluateAutoCastDeadman } from "../src/routes/autocast/deadman.ts";
import {
  handleIngestAutoCastLiveFloor,
  ingestRawAutoCastLiveFloorSnapshot,
  persistAutoCastLiveFloorSnapshot,
} from "../src/routes/autocast/storage.ts";
import { projectV3AutoCastView } from "../src/routes/autocast/v3-projection.ts";
import { evaluateHomeInfraDeadman, persistTenantHomeInfraSnapshot } from "../src/routes/home-infra.ts";
import { handleIngestHost } from "../src/routes/ingest.ts";
import { getKvCache, recordChecksAndIncidents, setKvCache } from "../src/storage.ts";
import {
  createTenantIngestToken,
  ensureTenantSpace,
  getTenantVaultEntry,
  openTenantJson,
  sealTenantJson,
  setTenantVaultEntry,
  setTenantVaultEntryIfVersion,
  updateTenantVaultEntryWithCas,
} from "../src/tenant/vault.ts";
import type { AutoCastDeadmanState, AutoCastV3DashboardSnapshot, Env } from "../src/types.ts";
import { classifyGpuCardState } from "../web/home-infra/compute-coordination.ts";
import { createTestD1 } from "./d1-mock.ts";
import { makeEnv } from "./helpers.ts";

function buildBaseV3Snapshot(overrides: Partial<AutoCastV3DashboardSnapshot> = {}): AutoCastV3DashboardSnapshot {
  return {
    schema: "opl.autocast.dashboard_snapshot.v3",
    generated_at: "2027-01-01T12:00:00Z",
    invariants_ok: true,
    conservation_check: {
      total_active: 10,
      aligned_count: 10,
      vault_pending_count: 0,
      live_pending_count: 0,
      quarantined_count: 0,
      blocked_compliance_count: 0,
      sum_partitions: 10,
    },
    throughput: {
      window_min: 60,
      committed_stages: 0,
      published_acks: 0,
      ep_per_hour: 0,
    },
    queue_depth: { active_leases: 0 },
    activity: { publisher_online: true },
    accounts: {
      acct_main: {
        account_id: "acct_main",
        series_count: 1,
        total_active: 10,
        aligned_count: 10,
        vault_pending_count: 0,
        live_published_count: 10,
        action_breakdown: {
          publish_new: 0,
          swap_video: 0,
          swap_cover: 0,
          swap_copy: 0,
          swap_carousel: 0,
        },
      },
    },
    nodes: [
      {
        node_id: "ws-m5",
        role: "state-hub+render-worker",
        status: "online",
        capabilities: ["render"],
        slots: {
          render_total: 2,
          render_busy: 0,
          sub_engines: { subtitle_engine: "2.6.0", voice_engine: "2.5.0" },
        },
      },
      {
        node_id: "pub-03",
        role: "publisher",
        status: "online",
        capabilities: ["publish"],
        slots: { outbox_pending: 5, active_tasks: [{ episode_title: "EP01" }] },
      },
    ],
    recent_events: [],
    overview: {
      series: [],
      accounts_meta: {
        acct_main: {
          display_name: "Main",
          primary_platform: "xiaohongshu",
          metrics: {
            total_views: 100,
            total_collects: 10,
            total_likes: 5,
            total_comments: 1,
            total_shares: 0,
            total_rise_fans: 2,
            account_inventory_total: 15,
            by_platform: {
              xiaohongshu: { account_inventory_total: 12, total_views: 60 },
              bilibili: { account_inventory_total: 8, total_views: 40 },
            },
          },
        },
      },
    },
    ...overrides,
  } as AutoCastV3DashboardSnapshot;
}

describe("Implicit Invariant Fixes (2027-01-01)", () => {
  it("INV-S03-21: escalates open minor incident to major on outage probe and dispatches alert when notifyOnDegraded=false", async () => {
    const db = createTestD1();
    const env = makeEnv(db, { ALERT_EMAIL_API_KEY: "resend-key" });
    const settings = defaultAlertSettings(env);
    settings.enabled = true;
    settings.notifyOnDegraded = false;
    settings.email.enabled = true;
    settings.email.recipients = ["ops@example.com"];
    settings.oplLinkPush.enabled = false;
    settings.webhook.enabled = false;
    await saveAlertSettings(env, settings, "admin@example.com", "2027-01-01T11:50:00Z");

    const fetchSpy = vi.fn(async () => new Response(JSON.stringify({ id: "mail_1" }), { status: 200 }));
    vi.stubGlobal("fetch", fetchSpy);

    const { SERVICES } = await import("../src/catalog.ts");
    const svc = SERVICES[0]!;

    // 1. Two degraded probes open a minor incident (suppressed by notifyOnDegraded=false)
    const openMinor = await recordChecksAndIncidents(
      db,
      [
        { serviceId: svc.id, checkedAt: "2027-01-01T12:00:00Z", ok: false, state: "degraded", statusCode: 429, latencyMs: 500, detail: {} },
        { serviceId: svc.id, checkedAt: "2027-01-01T12:01:00Z", ok: false, state: "degraded", statusCode: 429, latencyMs: 550, detail: {} },
      ],
      "2027-01-01T12:01:00Z",
    );
    expect(openMinor).toHaveLength(1);
    expect(openMinor[0]?.severity).toBe("minor");
    await dispatchIncidentTransitions(env, openMinor, "2027-01-01T12:01:00Z");
    expect(fetchSpy).toHaveBeenCalledTimes(0);

    // 2. Outage probe escalates the existing open minor incident to major and emits notification
    const escalated = await recordChecksAndIncidents(
      db,
      [
        { serviceId: svc.id, checkedAt: "2027-01-01T12:02:00Z", ok: false, state: "outage", statusCode: 503, latencyMs: 1200, detail: {} },
      ],
      "2027-01-01T12:02:00Z",
    );
    expect(escalated).toHaveLength(1);
    expect(escalated[0]?.eventType).toBe("incident_open");
    expect(escalated[0]?.severity).toBe("major");
    const rowAfterEsc = await db
      .prepare(`SELECT severity, fail_streak FROM incidents WHERE service_id = ?1 AND status = 'open'`)
      .bind(svc.id)
      .first<{ severity: string; fail_streak: number }>();
    expect(rowAfterEsc?.severity).toBe("major");
    expect(rowAfterEsc?.fail_streak).toBe(3);

    await dispatchIncidentTransitions(env, escalated, "2027-01-01T12:02:00Z");
    expect(fetchSpy).toHaveBeenCalledTimes(1);

    // 3. Repeated outage probe does NOT emit duplicate escalation notification
    const repeatOutage = await recordChecksAndIncidents(
      db,
      [
        { serviceId: svc.id, checkedAt: "2027-01-01T12:03:00Z", ok: false, state: "outage", statusCode: 503, latencyMs: 1300, detail: {} },
      ],
      "2027-01-01T12:03:00Z",
    );
    expect(repeatOutage).toHaveLength(0);

    // 4. Two OK probes resolve with openedSeverity='major' so recovery email fires even when notifyOnDegraded=false
    const resolved = await recordChecksAndIncidents(
      db,
      [
        { serviceId: svc.id, checkedAt: "2027-01-01T12:04:00Z", ok: true, state: "operational", statusCode: 200, latencyMs: 30, detail: {} },
        { serviceId: svc.id, checkedAt: "2027-01-01T12:05:00Z", ok: true, state: "operational", statusCode: 200, latencyMs: 25, detail: {} },
      ],
      "2027-01-01T12:05:00Z",
    );
    expect(resolved).toHaveLength(1);
    expect(resolved[0]?.eventType).toBe("incident_resolved");
    expect(resolved[0]?.openedSeverity).toBe("major");
    await dispatchIncidentTransitions(env, resolved, "2027-01-01T12:05:00Z");
    expect(fetchSpy).toHaveBeenCalledTimes(2);
    vi.unstubAllGlobals();
  });

  it("INV-S03-22: preserves alertSince/staleSince on delivery failure, re-alerts on new lagging sub-engine signature, and serializes CAS updates", async () => {
    const db = createTestD1();
    const env = makeEnv(db, {
      ALERT_EMAIL_API_KEY: "resend-key",
      TENANT_VAULT_KEY: "inv-s03-22-secret-key-32-chars!!",
    });
    const settings = defaultAlertSettings(env);
    settings.enabled = true;
    settings.email.enabled = true;
    settings.email.recipients = ["owner@example.com"];
    settings.oplLinkPush.enabled = false;
    settings.webhook.enabled = false;
    await saveAlertSettings(env, settings, "admin@example.com", "2027-01-01T11:00:00Z");

    const space = await ensureTenantSpace(
      env,
      { tenantSub: "sub_dm", tenantEmail: "owner@example.com", staleThresholdMinutes: 10, autocastStaleMinutes: 10, alertsEnabled: true },
      "2027-01-01T11:00:00Z",
    );

    // 1. Seed existing deadman with alertSince = 11:00:00Z, simulate V3 outage delivery failure -> alertSince must stay 11:00:00Z
    await setTenantVaultEntry(
      env,
      "sub_dm",
      "autocast:deadman",
      {
        status: "ok",
        reason: null,
        alertSince: "2027-01-01T11:00:00Z",
        lastAlertAt: null,
        lastRecoveryAt: null,
        recentEvents: [],
      } satisfies AutoCastDeadmanState,
      3600 * 24,
      Date.parse("2027-01-01T11:00:00Z"),
    );

    const outageV3 = buildBaseV3Snapshot({
      generated_at: "2027-01-01T12:00:00Z",
      invariants_ok: false,
      health: {
        state: "outage",
        headline: "Outage",
        headline_en: "Outage",
        subheadline: "drift",
        subheadline_en: "drift",
        reasons: ["invariant_drift"],
      },
    });
    await ingestRawAutoCastLiveFloorSnapshot(env, outageV3 as unknown as Record<string, unknown>, Date.parse("2027-01-01T12:00:00Z"), {
      tenantSub: "sub_dm",
      tenantEmail: "owner@example.com",
      space,
    });

    vi.stubGlobal("fetch", vi.fn(async () => new Response("fail", { status: 502 })));
    await evaluateAutoCastDeadman(env, "2027-01-01T12:01:00Z");
    const dmAfterFail = await getTenantVaultEntry<AutoCastDeadmanState>(env, "sub_dm", "autocast:deadman", "2027-01-01T12:01:01Z");
    expect(dmAfterFail?.status).toBe("ok");
    expect(dmAfterFail?.alertSince).toBe("2027-01-01T11:00:00Z");

    // 2. Home infra deadman preserves staleSince on delivery failure
    await persistTenantHomeInfraSnapshot(
      env,
      { tenantSub: "sub_dm", tenantEmail: "owner@example.com", space },
      { collectorHost: "pve-1", collectedAt: "2027-01-01T11:30:00Z", localNodes: [], sites: [], backups: [] },
      Date.parse("2027-01-01T11:30:00Z"),
      { skipAlertDispatch: true },
    );
    await setTenantVaultEntry(
      env,
      "sub_dm",
      "home_infra:deadman",
      {
        status: "ok",
        staleSince: "2027-01-01T10:00:00Z",
        lastAlertAt: null,
        lastRecoveryAt: null,
        recentEvents: [],
      },
      3600 * 24,
      Date.parse("2027-01-01T11:31:00Z"),
    );
    await evaluateHomeInfraDeadman(env, "2027-01-01T12:01:00Z");
    const hiDmAfterFail = await getTenantVaultEntry<{ status: string; staleSince: string | null }>(
      env,
      "sub_dm",
      "home_infra:deadman",
      "2027-01-01T12:01:01Z",
    );
    expect(hiDmAfterFail?.status).toBe("ok");
    expect(hiDmAfterFail?.staleSince).toBe("2027-01-01T10:00:00Z");

    // 3. Fence-lag dedup re-notifies when a second lagging sub-engine changes the signature
    const t0 = Date.parse("2027-01-01T12:10:00Z");
    const apnsCalls: string[] = [];
    const { encodeBase64UrlNoPad } = await import("../src/alerts/hpke.ts");
    const apnsKp = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign"]);
    const pkcs8 = new Uint8Array(await crypto.subtle.exportKey("pkcs8", apnsKp.privateKey));
    const pemB64 = Buffer.from(pkcs8).toString("base64").replace(/(.{64})/g, "$1\n");
    const pemHeader = ["-----BEGIN", " PRIVATE KEY-----"].join("");
    const pemFooter = ["-----END", " PRIVATE KEY-----"].join("");
    const testPem = `${pemHeader}\n${pemB64}\n${pemFooter}`;
    const pushEnv: Env = {
      ...env,
      APNS_TEAM_ID: "TEAM123456",
      APNS_KEY_ID: "KEY1234567",
      APNS_PRIVATE_KEY: testPem,
      APNS_BUNDLE_ID: "org.onepersonlab.link",
    };
    const kp = (await crypto.subtle.generateKey({ name: "X25519" }, true, ["deriveBits"])) as CryptoKeyPair;
    const ownerPub = encodeBase64UrlNoPad(new Uint8Array(await crypto.subtle.exportKey("raw", kp.publicKey)));
    const pushSettings = defaultAlertSettings(pushEnv);
    pushSettings.enabled = true;
    pushSettings.oplLinkPush.enabled = true;
    pushSettings.oplLinkPush.targets = [{ id: "dev1", name: "iPhone", apnsToken: "bb".repeat(32), publicKey: ownerPub, sandbox: false, enabled: true, source: "opl_cloud", accountEmail: "owner@example.com", updatedAt: "2027-01-01T12:00:00Z" }];
    await saveAlertSettings(pushEnv, pushSettings, "admin@example.com", "2027-01-01T12:05:00Z");
    const apnsTransport = async (_host: string, _tok: string, _h: Record<string, string>, body: string) => {
      apnsCalls.push(body);
      return { ok: true, status: 200 };
    };

    const target = { tenantSub: "sub_dm", tenantEmail: "owner@example.com", space };
    const makeLagSnap = (tsMs: number, subEngines: Record<string, string>) =>
      buildBaseV3Snapshot({
        generated_at: new Date(tsMs).toISOString(),
        nodes: [
          { node_id: "ws-m5", role: "state-hub", status: "online", capabilities: [], slots: { sub_engines: { subtitle_engine: "2.6.0", voice_engine: "2.5.0" } } },
          { node_id: "ws-4090", role: "render-worker", status: "online", capabilities: ["render"], slots: { render_ok: true, render_total: 2, sub_engines: subEngines } },
        ],
      });

    await ingestRawAutoCastLiveFloorSnapshot(pushEnv, makeLagSnap(t0, { subtitle_engine: "2.5.0", voice_engine: "2.5.0" }) as unknown as Record<string, unknown>, t0, target, { skipAlertDispatch: true });
    await ingestRawAutoCastLiveFloorSnapshot(pushEnv, makeLagSnap(t0 + 14 * 60_000, { subtitle_engine: "2.5.0", voice_engine: "2.5.0" }) as unknown as Record<string, unknown>, t0 + 14 * 60_000, target, { skipAlertDispatch: true });
    await evaluateAutoCastDeadman(pushEnv, new Date(t0 + 16 * 60_000).toISOString(), { apnsTransport });
    expect(apnsCalls).toHaveLength(1);

    // Same signature stays deduplicated
    await evaluateAutoCastDeadman(pushEnv, new Date(t0 + 18 * 60_000).toISOString(), { apnsTransport });
    expect(apnsCalls).toHaveLength(1);

    // New lagging sub-engine (voice_engine regresses) changes signature -> re-alerts!
    await ingestRawAutoCastLiveFloorSnapshot(pushEnv, makeLagSnap(t0 + 19 * 60_000, { subtitle_engine: "2.5.0", voice_engine: "2.4.0" }) as unknown as Record<string, unknown>, t0 + 19 * 60_000, target, { skipAlertDispatch: true });
    await evaluateAutoCastDeadman(pushEnv, new Date(t0 + 20 * 60_000).toISOString(), { apnsTransport });
    expect(apnsCalls).toHaveLength(2);
    const dmAfterSig = await getTenantVaultEntry<AutoCastDeadmanState>(pushEnv, "sub_dm", "autocast:deadman", new Date(t0 + 20 * 60_000 + 1000).toISOString());
    expect(dmAfterSig?.fenceNotifiedNodes?.["WS-4090"]?.signature).toBe("subtitle_engine:2.5.0<2.6.0,voice_engine:2.4.0<2.5.0");

    // 4. CAS prevents lost updates on concurrent VAULT_DEADMAN_KEY writers
    const baseState: AutoCastDeadmanState = { status: "ok", reason: null, alertSince: null, lastAlertAt: null, lastRecoveryAt: null, fenceLaggingSince: { "WS-4090": "2027-01-01T12:10:00Z" }, recentEvents: [] };
    await setTenantVaultEntry(env, "sub_cas", "autocast:deadman", baseState, 3600, t0);
    const [r1, r2] = await Promise.all([
      updateTenantVaultEntryWithCas<AutoCastDeadmanState>(env, "sub_cas", "autocast:deadman", 3600, t0 + 1000, (cur) => ({
        ...(cur ?? baseState),
        fenceLaggingSince: { ...(cur?.fenceLaggingSince ?? {}), "WS-A": "2027-01-01T12:11:00Z" },
      })),
      updateTenantVaultEntryWithCas<AutoCastDeadmanState>(env, "sub_cas", "autocast:deadman", 3600, t0 + 1000, (cur) => ({
        ...(cur ?? baseState),
        fenceLaggingSince: { ...(cur?.fenceLaggingSince ?? {}), "WS-B": "2027-01-01T12:12:00Z" },
      })),
    ]);
    expect(r1.committed).toBe(true);
    expect(r2.committed).toBe(true);
    const casMerged = await getTenantVaultEntry<AutoCastDeadmanState>(env, "sub_cas", "autocast:deadman", new Date(t0 + 2000).toISOString());
    expect(casMerged?.fenceLaggingSince?.["WS-A"]).toBe("2027-01-01T12:11:00Z");
    expect(casMerged?.fenceLaggingSince?.["WS-B"]).toBe("2027-01-01T12:12:00Z");

    // Stale version rejection directly verified
    const staleWrite = await setTenantVaultEntryIfVersion(env, "sub_cas", "autocast:deadman", "wrong-ver", baseState, 3600, t0 + 3000);
    expect(staleWrite.ok).toBe(false);
    vi.unstubAllGlobals();
  });

  it("INV-S03-23: prevents inventory inversion across by_platform sum and funnel.liveTotalEpisodes with finite guards", () => {
    const v3 = buildBaseV3Snapshot();
    const view = projectV3AutoCastView(
      { tenantSub: "t1", tenantEmail: "u@example.com" },
      {
        schema: "opl.autocast.dashboard_snapshot.v3",
        collectorHost: "hub",
        collectedAt: "2027-01-01T12:00:00Z",
        activeWorkCount: 0,
        guardian: { online: true, vaultMounted: true, uptimeSeconds: 0, managedPoolsTotal: 1, poolsRunning: 0, poolsCompleted: 10, totalAutoHeals: 0 },
        workloads: {} as never,
        stages: [],
        nodes: [],
        workerPools: [],
        activeEpisodes: [],
        receivedAt: "2027-01-01T12:00:00Z",
      },
      v3,
      [],
      { status: "ok", reason: null, alertSince: null, lastAlertAt: null, lastRecoveryAt: null, recentEvents: [] },
      20,
      Date.parse("2027-01-01T12:00:00Z"),
    );
    expect(view.matrix?.accounts[0]?.accountInventoryTotal).toBe(20);
    expect(view.funnel.liveTotalEpisodes).toBe(20);

    // NaN / negative values safely coerced to 0
    const badV3 = buildBaseV3Snapshot({
      overview: {
        series: [],
        accounts_meta: {
          acct_main: {
            account_id: "acct_main",
            display_name: "Main",
            metrics: {
              account_inventory_total: Number.NaN,
              by_platform: {
                xiaohongshu: { account_inventory_total: Number.POSITIVE_INFINITY },
                bilibili: { account_inventory_total: -5 },
              },
            },
          },
        },
      },
    });
    const badView = projectV3AutoCastView(
      { tenantSub: "t1", tenantEmail: "u@example.com" },
      {
        schema: "opl.autocast.dashboard_snapshot.v3",
        collectorHost: "hub",
        collectedAt: "2027-01-01T12:00:00Z",
        activeWorkCount: 0,
        guardian: { online: true, vaultMounted: true, uptimeSeconds: 0, managedPoolsTotal: 1, poolsRunning: 0, poolsCompleted: 10, totalAutoHeals: 0 },
        workloads: {} as never,
        stages: [],
        nodes: [],
        workerPools: [],
        activeEpisodes: [],
        receivedAt: "2027-01-01T12:00:00Z",
      },
      badV3,
      [],
      { status: "ok", reason: null, alertSince: null, lastAlertAt: null, lastRecoveryAt: null, recentEvents: [] },
      20,
      Date.parse("2027-01-01T12:00:00Z"),
    );
    expect(badView.matrix?.accounts[0]?.accountInventoryTotal).toBe(10);
    expect(badView.funnel.liveTotalEpisodes).toBe(10);
  });

  it("INV-S03-24: rejects invalid/far-future collectedAt at HTTP ingest (allowing <=5m skew) and self-heals poisoned watermarks", async () => {
    const db = createTestD1();
    const env = makeEnv(db, {
      INGEST_TOKEN: "host-tok-123",
      TENANT_VAULT_KEY: "inv-s03-24-secret-key-32-chars!!",
    });
    const { token: acTok } = await createTenantIngestToken(env, {
      tenantSub: "sub_clk",
      tenantEmail: "clk@example.com",
      scopes: ["autocast"],
    });
    const baseFloor = {
      schema: "opl.autocast_live_floor.v1",
      collectorHost: "hub",
      collectedAt: "2027-01-01T12:00:00Z",
      activeWorkCount: 0,
      guardian: { online: true, vaultMounted: true, uptimeSeconds: 0, managedPoolsTotal: 1, poolsRunning: 0, poolsCompleted: 0, totalAutoHeals: 0 },
      workloads: { remake: { total: 0, completed: 0, inFlight: 0, remaining: 0 }, newProd: { total: 0, completed: 0, inFlight: 0, remaining: 0 }, inPlaceUpdate: { total: 0, completed: 0, inFlight: 0, remaining: 0 }, newPublish: { totalQueued: 0, dailyQuotaPerAccount: 10, activeAccounts: 1, todayDate: "2027-01-01", allQuotasFull: false, combinedTodayPublished: 0, combinedDailyQuota: 10 } },
      stages: [],
      nodes: [],
      workerPools: [],
      activeEpisodes: [],
    };

    const badAc = await handleIngestAutoCastLiveFloor(
      new Request(`${env.APP_ORIGIN}/api/ingest/autocast/live-floor`, {
        method: "POST",
        headers: { Authorization: `Bearer ${acTok}`, "Content-Type": "application/json" },
        body: JSON.stringify({ ...baseFloor, collectedAt: "not-a-timestamp" }),
      }),
      env,
    );
    expect(badAc.status).toBe(400);

    const futAc = await handleIngestAutoCastLiveFloor(
      new Request(`${env.APP_ORIGIN}/api/ingest/autocast/live-floor`, {
        method: "POST",
        headers: { Authorization: `Bearer ${acTok}`, "Content-Type": "application/json" },
        body: JSON.stringify({ ...baseFloor, collectedAt: "2099-01-01T00:00:00Z" }),
      }),
      env,
    );
    expect(futAc.status).toBe(400);

    const slightSkewIso = new Date(Date.now() + 120_000).toISOString();
    const okAc = await handleIngestAutoCastLiveFloor(
      new Request(`${env.APP_ORIGIN}/api/ingest/autocast/live-floor`, {
        method: "POST",
        headers: { Authorization: `Bearer ${acTok}`, "Content-Type": "application/json" },
        body: JSON.stringify({ ...baseFloor, collectedAt: slightSkewIso }),
      }),
      env,
    );
    expect(okAc.status).toBe(200);

    // /api/ingest/host validation
    const badHost = await handleIngestHost(
      new Request(`${env.APP_ORIGIN}/api/ingest/host`, {
        method: "POST",
        headers: { Authorization: "Bearer host-tok-123", "Content-Type": "application/json" },
        body: JSON.stringify({ hostId: "h1", region: "sv", collectedAt: "garbage", host: {} }),
      }),
      env,
    );
    expect(badHost.status).toBe(400);

    const futHost = await handleIngestHost(
      new Request(`${env.APP_ORIGIN}/api/ingest/host`, {
        method: "POST",
        headers: { Authorization: "Bearer host-tok-123", "Content-Type": "application/json" },
        body: JSON.stringify({ hostId: "h1", region: "sv", collectedAt: "2099-01-01T00:00:00Z", host: {} }),
      }),
      env,
    );
    expect(futHost.status).toBe(400);

    // Internal persistAutoCastLiveFloorSnapshot clamps future collectedAt and ignores poisoned year-2099 existing watermark
    const space = await ensureTenantSpace(env, { tenantSub: "sub_clk2", tenantEmail: "clk2@example.com" }, "2027-01-01T12:00:00Z");
    const nowMs = Date.parse("2027-01-01T12:00:00Z");
    await setTenantVaultEntry(env, "sub_clk2", "autocast:live_floor", { ...baseFloor, collectedAt: "2099-01-01T00:00:00Z", receivedAt: "2027-01-01T11:59:00Z" }, 3600, nowMs);
    const healed = await persistAutoCastLiveFloorSnapshot(env, { ...(baseFloor as Record<string, unknown>), collectedAt: "2099-01-01T00:00:00Z" } as never, nowMs, { tenantSub: "sub_clk2", tenantEmail: "clk2@example.com", space });
    expect(healed.ignoredStale).toBe(false);
    expect(healed.stored.collectedAt).toBe("2027-01-01T12:00:00.000Z");

    // processHostNetworkTelemetry stores canonical ISO and self-heals poisoned watermark
    await setKvCache(
      db,
      "host:traffic:v1:h1",
      {
        lastCollectedAt: "2099-01-01T00:00:00Z",
        lastRxBytes: 100,
        lastTxBytes: 100,
        lastOutSegs: null,
        lastRetransSegs: null,
        lastRxMbps: null,
        lastTxMbps: null,
        lastTcpRetransPct: null,
        dayUtc: "2099-01-01",
        dayRxBytes: 0,
        dayTxBytes: 0,
        monthUtc: "2099-01",
        monthRxBytes: 0,
        monthTxBytes: 0,
        recentDeltas: [],
        retransStreak: 0,
        sendqStreak: 0,
        burstStreak: 0,
        activeNetAlerts: {},
      },
      3600,
      nowMs,
    );
    const netRes = await processHostNetworkTelemetry(
      db,
      "h1",
      "sv",
      { hostId: "h1", region: "sv", collectedAt: "not-a-date", host: { eth0RxBytes: 200, eth0TxBytes: 300 } as never },
      "2027-01-01T12:00:00.000Z",
    );
    expect(netRes.payload.collectedAt).toBe("2027-01-01T12:00:00.000Z");
    const savedState = await getKvCache<{ lastCollectedAt: string }>(db, "host:traffic:v1:h1", "2027-01-01T12:00:01Z");
    expect(savedState?.lastCollectedAt).toBe("2027-01-01T12:00:00.000Z");
  });

  it("INV-S03-25: classifies low-util high-VRAM GPU (>13.3 GiB card) as hold instead of free", () => {
    expect(classifyGpuCardState({ index: 0, name: "H100", utilPct: 2, vramUsedMib: 10240, vramTotalMib: 98304 }, false)).toBe("hold");
    expect(classifyGpuCardState({ index: 0, name: "Unknown", utilPct: 0, vramUsedMib: 2048, vramTotalMib: 0 }, false)).toBe("hold");
    expect(classifyGpuCardState({ index: 0, name: "H100", utilPct: 2, vramUsedMib: 1024, vramTotalMib: 98304 }, false)).toBe("free");
    expect(classifyGpuCardState({ index: 0, name: "H100", utilPct: 10, vramUsedMib: 10240, vramTotalMib: 98304 }, false)).toBe("free");
    expect(classifyGpuCardState({ index: 0, name: "H100", utilPct: 20, vramUsedMib: 10240, vramTotalMib: 98304 }, false)).toBe("active");
  });

  it("INV-S10-13: aggregates outboxPending across all publisher nodes without double-counting legacy same-node max", () => {
    const dummyFloor = {
      schema: "opl.autocast.dashboard_snapshot.v3",
      collectorHost: "hub",
      collectedAt: "2027-01-01T12:00:00Z",
      activeWorkCount: 0,
      guardian: { online: true, vaultMounted: true, uptimeSeconds: 0, managedPoolsTotal: 1, poolsRunning: 0, poolsCompleted: 0, totalAutoHeals: 0 },
      workloads: {} as never,
      stages: [],
      nodes: [],
      workerPools: [],
      activeEpisodes: [],
      receivedAt: "2027-01-01T12:00:00Z",
    };
    const dm: AutoCastDeadmanState = { status: "ok", reason: null, alertSince: null, lastAlertAt: null, lastRecoveryAt: null, recentEvents: [] };

    // Multi-node: PUB-03 (outbox_pending=5) + pub-bili (bili_outbox_pending=7) -> 12
    const multiV3 = buildBaseV3Snapshot({
      nodes: [
        { node_id: "pub-bili", role: "publisher", status: "online", capabilities: ["publish"], slots: { bili_outbox_pending: 7, active_tasks: [{ episode_title: "Bili1" }] } },
        { node_id: "pub-03", role: "publisher", status: "online", capabilities: ["publish"], slots: { outbox_pending: 5, active_tasks: [{ episode_title: "Xhs1" }] } },
      ],
    });
    const multiView = projectV3AutoCastView({ tenantSub: "t1", tenantEmail: "u@example.com" }, dummyFloor, multiV3, [], dm, 20, Date.parse("2027-01-01T12:00:00Z"));
    expect(multiView.v3Lanes?.publisher?.outboxPending).toBe(12);
    expect(multiView.v3Lanes?.publisher?.activeTasksCount).toBe(2);

    // Same-node legacy Hub (ops_scheduler.rs:3545 writes outbox_pending = max(5, 7) = 7 alongside bili_outbox_pending = 7) -> 7 (no double count!)
    const legacySameV3 = buildBaseV3Snapshot({
      nodes: [
        { node_id: "pub-03", role: "publisher", status: "online", capabilities: ["publish"], slots: { outbox_pending: 7, bili_outbox_pending: 7 } },
      ],
    });
    const legacySameView = projectV3AutoCastView({ tenantSub: "t1", tenantEmail: "u@example.com" }, dummyFloor, legacySameV3, [], dm, 20, Date.parse("2027-01-01T12:00:00Z"));
    expect(legacySameView.v3Lanes?.publisher?.outboxPending).toBe(7);

    // Same-node explicit Hub (xhs_outbox_pending=5 + bili_outbox_pending=7) -> 12
    const explicitSameV3 = buildBaseV3Snapshot({
      nodes: [
        { node_id: "pub-03", role: "publisher", status: "online", capabilities: ["publish"], slots: { outbox_pending: 12, xhs_outbox_pending: 5, bili_outbox_pending: 7 } },
      ],
    });
    const explicitSameView = projectV3AutoCastView({ tenantSub: "t1", tenantEmail: "u@example.com" }, dummyFloor, explicitSameV3, [], dm, 20, Date.parse("2027-01-01T12:00:00Z"));
    expect(explicitSameView.v3Lanes?.publisher?.outboxPending).toBe(12);

    // mergeCanonicalV3Nodes retains max bili_outbox_pending / xhs_outbox_pending
    const merged = mergeCanonicalV3Nodes([
      { node_id: "pub-03-a", role: "publisher", status: "online", capabilities: [], slots: { xhs_outbox_pending: 3, bili_outbox_pending: 7 } },
      { node_id: "pub-03-b", role: "publisher", status: "online", capabilities: [], slots: { xhs_outbox_pending: 5, bili_outbox_pending: 4 } },
    ]);
    expect((merged[0]?.slots as Record<string, unknown>)?.xhs_outbox_pending).toBe(5);
    expect((merged[0]?.slots as Record<string, unknown>)?.bili_outbox_pending).toBe(7);
  });

  it("INV-S03-26: eliminates colon AAD collisions for new ciphertexts while remaining backward-compatible with legacy AAD", async () => {
    const db = createTestD1();
    const env = makeEnv(db, { TENANT_VAULT_KEY: "inv-s03-26-secret-key-32-chars!!" });

    // New ciphertext sealed for ("a:b", "c") must NOT decrypt as ("a", "b:c")
    const sealed = await sealTenantJson(env, "a:b", "c", { secret: "tenant-a-b" });
    expect(await openTenantJson<{ secret: string }>(env, "a:b", "c", sealed)).toEqual({ secret: "tenant-a-b" });
    expect(await openTenantJson(env, "a", "b:c", sealed)).toBeNull();

    // Manually construct a legacy colon-AAD v1 ciphertext and verify openTenantJson still decrypts it
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const enc = new TextEncoder();
    const baseKey = await crypto.subtle.importKey("raw", enc.encode(env.TENANT_VAULT_KEY!), "HKDF", false, ["deriveKey"]);
    const aesKey = await crypto.subtle.deriveKey(
      { name: "HKDF", hash: "SHA-256", salt: enc.encode("opl-status-tenant-vault-v1"), info: enc.encode("opl-status-private-space-aes256gcm") },
      baseKey,
      { name: "AES-GCM", length: 256 },
      false,
      ["encrypt"],
    );
    const legacyCt = new Uint8Array(
      await crypto.subtle.encrypt(
        { name: "AES-GCM", iv, additionalData: enc.encode("v1:tenant_old:autocast:deadman") },
        aesKey,
        enc.encode(JSON.stringify({ legacyOk: true })),
      ),
    );
    const toB64Url = (u: Uint8Array) => Buffer.from(u).toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
    const legacySealed = `v1.${toB64Url(iv)}.${toB64Url(legacyCt)}`;
    expect(await openTenantJson<{ legacyOk: boolean }>(env, "tenant_old", "autocast:deadman", legacySealed)).toEqual({ legacyOk: true });
    // Wrong key still fails closed
    expect(await openTenantJson(env, "tenant_other", "autocast:deadman", legacySealed)).toBeNull();
  });
});
