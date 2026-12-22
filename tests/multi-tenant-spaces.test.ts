import { afterEach, describe, expect, it, vi } from "vitest";
import { handleHttpRequest } from "../src/api.ts";
import { handleOidcCallback, sha256Base64Url, sha256Hex, signPayload } from "../src/auth/oidc.ts";
import { setKvCache } from "../src/storage.ts";
import { openTenantJson } from "../src/tenant/vault.ts";
import type { AutoCastView, Env, HomeInfraPayload, HomeInfraView } from "../src/types.ts";
import { buildHomeTopologyGraph, buildMultiSiteTopologyGraph } from "../web/home-infra/graph-builder.ts";
import { resetCachedOplLangForTests, setUiLocale } from "../web/shared/i18n.ts";
import { renderAutoCastPage } from "../web/views/autocast.ts";
import { createTestD1 } from "./d1-mock.ts";
import { makeEnv } from "./helpers.ts";

async function issueSignedTestSessionCookie(
  env: Env,
  user: { sub: string; email: string; name: string; role: string },
): Promise<string> {
  const sid = `sid-${user.sub}-${Date.now()}`;
  const sessionHash = await sha256Hex(sid);
  const nowMs = Date.now();
  const nowIso = new Date(nowMs).toISOString();
  const expSec = Math.floor(nowMs / 1000) + 3600;
  const expiresAt = new Date(expSec * 1000).toISOString();

  await env.DB.prepare(
    `INSERT INTO sessions (session_hash, sub, email, name, role, notification_email, notification_email_verified, oidc_access_token, created_at, expires_at)
     VALUES (?1, ?2, ?3, ?4, ?5, ?6, 1, null, ?7, ?8)`,
  )
    .bind(sessionHash, user.sub, user.email, user.name, user.role, user.email, nowIso, expiresAt)
    .run();

  const signed = await signPayload(
    env.SESSION_SECRET,
    JSON.stringify({
      v: 1,
      sid,
      sub: user.sub,
      email: user.email,
      name: user.name,
      role: user.role,
      notificationEmail: user.email,
      notificationEmailVerified: true,
      exp: expSec,
      d1Persisted: true,
    }),
  );
  return `opl_status_sid=${encodeURIComponent(signed)}`;
}

describe("Multi-Tenant Private Spaces (OIDC owner_sub + AES-256-GCM Vault + Self-Service Tokens)", () => {
  it("isolates admin tenant vs regular OIDC tenant private spaces, encrypts D1 payloads, and supports dynamic topologyConfig", async () => {
    const db = createTestD1();
    const env = makeEnv(db, {
      TENANT_VAULT_KEY: "unit-test-master-vault-secret-32chars!!",
    });

    const aliceCookie = await issueSignedTestSessionCookie(env, {
      sub: "6",
      email: "alice@example.org",
      name: "Alice PI",
      role: "admin",
    });
    const bobCookie = await issueSignedTestSessionCookie(env, {
      sub: "42",
      email: "bob@example.org",
      name: "Bob Member",
      role: "member",
    });

    // 1. Both tenants mint their own self-service opls_ ingest tokens
    const aliceTkResp = await handleHttpRequest(
      new Request(`${env.APP_ORIGIN}/api/tenant/tokens`, {
        method: "POST",
        headers: {
          Origin: env.APP_ORIGIN,
          Cookie: aliceCookie,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ label: "alice-home-pve", scopes: ["home_infra", "autocast"] }),
      }),
      env,
    );
    expect(aliceTkResp.status).toBe(200);
    const aliceTkJson = (await aliceTkResp.json()) as {
      ok: boolean;
      token: string;
      tokenInfo: { id: string };
    };
    expect(aliceTkJson.ok).toBe(true);
    expect(aliceTkJson.token.startsWith("opls_")).toBe(true);

    const bobTkResp = await handleHttpRequest(
      new Request(`${env.APP_ORIGIN}/api/tenant/tokens`, {
        method: "POST",
        headers: {
          Origin: env.APP_ORIGIN,
          Cookie: bobCookie,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ label: "bob-mini-router", scopes: ["home_infra"] }),
      }),
      env,
    );
    expect(bobTkResp.status).toBe(200);
    const bobTkJson = (await bobTkResp.json()) as {
      ok: boolean;
      token: string;
      tokenInfo: { id: string };
    };
    expect(bobTkJson.token.startsWith("opls_")).toBe(true);

    // 2. Bob cannot revoke Alice's token, nor access /api/admin/*
    const crossRevoke = await handleHttpRequest(
      new Request(`${env.APP_ORIGIN}/api/tenant/tokens?id=${encodeURIComponent(aliceTkJson.tokenInfo.id)}`, {
        method: "DELETE",
        headers: { Origin: env.APP_ORIGIN, Cookie: bobCookie },
      }),
      env,
    );
    const crossRevokeJson = (await crossRevoke.json()) as { deleted: boolean };
    expect(crossRevokeJson.deleted).toBe(false);

    const bobAdminAlerts = await handleHttpRequest(
      new Request(`${env.APP_ORIGIN}/api/admin/alerts`, {
        headers: { Cookie: bobCookie },
      }),
      env,
    );
    expect(bobAdminAlerts.status).toBe(403);

    const bobAdminRefresh = await handleHttpRequest(
      new Request(`${env.APP_ORIGIN}/api/admin/refresh`, {
        method: "POST",
        headers: { Origin: env.APP_ORIGIN, Cookie: bobCookie },
      }),
      env,
    );
    expect(bobAdminRefresh.status).toBe(403);

    // 3. Alice pushes rich multi-site home-infra with custom topologyConfig + AutoCast production
    const aliceHomePayload: HomeInfraPayload = {
      collectorHost: "alice-hv-02",
      collectedAt: "2026-12-10T10:00:00Z",
      wan: {
        status: "online",
        downloadMbps: 920,
        uploadMbps: 110,
        latencyMs: 4.2,
        clients: 48,
        source: "UniFi",
      },
      localNodes: [
        {
          id: "home-gateway",
          name: "Alice Core Gateway",
          category: "gateway",
          ip: "198.51.100.1",
          ok: true,
          state: "operational",
          summary: "Dual-WAN active",
        },
        {
          id: "r76s-1",
          name: "Alice Edge PVE #1",
          category: "pve",
          ip: "198.51.100.2",
          ok: true,
          state: "operational",
          summary: "PVE healthy",
        },
      ],
      sites: [
        {
          id: "site-alice-home",
          name: "Alice-Home",
          model: "UDM Pro Max",
          state: "operational",
          connected: true,
          deviceTotal: 12,
          deviceOnline: 12,
          coreDevices: [],
          devices: [
            { name: "Alice-Core", model: "UDM Pro Max", shortname: "UDMEA4C", status: "online", ip: "198.51.100.1" },
            { name: "FloorA-Living", model: "U6 Ent IW", shortname: "U6EIW", status: "online", ip: "198.51.100.21" },
          ],
        },
        {
          id: "site-alice-lab",
          name: "Alice-Studio",
          model: "UDR",
          state: "operational",
          connected: true,
          deviceTotal: 2,
          deviceOnline: 2,
          coreDevices: [],
          devices: [],
        },
      ],
      backups: [{ name: "Daily Snapshot", ok: true, ageHours: 2.5, detail: "OK" }],
      topologyConfig: {
        siteDisplayNames: {
          "alice-home": "Alice 主宅核心网",
          "alice-studio": "Alice 创作工作室",
        },
        apGroupPrefixes: {
          wiredA: "FloorA-",
        },
        home: {
          wan: { label: "Alice 千兆光纤边界" },
          gateway: { defaultName: "Alice 核心防火墙" },
        },
      },
    };

    const aliceIngestResp = await handleHttpRequest(
      new Request(`${env.APP_ORIGIN}/api/ingest/home-infra`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${aliceTkJson.token}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify(aliceHomePayload),
      }),
      env,
    );
    expect(aliceIngestResp.status).toBe(200);

    const aliceAcResp = await handleHttpRequest(
      new Request(`${env.APP_ORIGIN}/api/ingest/autocast/production`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${aliceTkJson.token}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          collectorHost: "alice-mac-studio",
          collectedAt: "2026-12-10T10:00:00Z",
          summary: {
            totalSeries: 3,
            totalPlannedEpisodes: 18,
            totalSealedEpisodes: 18,
            papercutSeries: 3,
            papercutEpisodes: 18,
            t1VividEpisodes: 0,
            collageEpisodes: 0,
            catalogCheckOk: true,
            qualityDebtCount: 0,
          },
          series: [],
        }),
      }),
      env,
    );
    expect(aliceAcResp.status).toBe(200);

    // 4. Bob pushes his own generic home-infra (and cannot push autocast because his token lacks 'autocast' scope)
    const bobForbiddenAc = await handleHttpRequest(
      new Request(`${env.APP_ORIGIN}/api/ingest/autocast/production`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${bobTkJson.token}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          collectorHost: "bob-mac",
          collectedAt: "2026-12-10T10:01:00Z",
          summary: {
            totalSeries: 1,
            totalPlannedEpisodes: 1,
            totalSealedEpisodes: 1,
            papercutSeries: 1,
            papercutEpisodes: 1,
            t1VividEpisodes: 0,
            collageEpisodes: 0,
            catalogCheckOk: true,
            qualityDebtCount: 0,
          },
          series: [],
        }),
      }),
      env,
    );
    expect(bobForbiddenAc.status).toBe(403);

    const bobIngestResp = await handleHttpRequest(
      new Request(`${env.APP_ORIGIN}/api/ingest/home-infra`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${bobTkJson.token}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          collectorHost: "bob-nuc",
          collectedAt: "2026-12-10T10:02:00Z",
          localNodes: [
            {
              id: "bob-synology",
              name: "Bob Private NAS",
              category: "nas",
              ip: "203.0.113.10",
              ok: true,
              state: "operational",
              summary: "RAID1 healthy",
            },
          ],
          sites: [
            {
              id: "bob-apt",
              name: "Bob-Apartment",
              model: "UXG Max",
              state: "operational",
              connected: true,
              deviceTotal: 1,
              deviceOnline: 1,
              coreDevices: [],
              devices: [],
            },
          ],
          backups: [],
        }),
      }),
      env,
    );
    expect(bobIngestResp.status).toBe(200);

    // 5. Verify raw D1 ciphertext is AES-256-GCM encrypted & bound to tenant_sub AAD
    const rawVaultRows = await db
      .prepare(`SELECT tenant_sub, entry_key, ciphertext FROM tenant_vault_entries`)
      .all<{ tenant_sub: string; entry_key: string; ciphertext: string }>();
    expect((rawVaultRows.results ?? []).length).toBeGreaterThanOrEqual(4);
    for (const row of rawVaultRows.results ?? []) {
      expect(/^v[12]\./.test(row.ciphertext)).toBe(true);
      expect(row.ciphertext).not.toContain("198.51.100.1");
      expect(row.ciphertext).not.toContain("203.0.113.10");
      expect(row.ciphertext).not.toContain("Alice 主宅核心网");
      expect(row.ciphertext).not.toContain("Bob Private NAS");
    }

    const aliceSnapRow = (rawVaultRows.results ?? []).find(
      (r) => r.tenant_sub === "6" && r.entry_key === "home_infra:snapshot",
    )!;
    const wrongTenantDecrypt = await openTenantJson(env, "42", "home_infra:snapshot", aliceSnapRow.ciphertext);
    expect(wrongTenantDecrypt).toBeNull();

    // 6. Verify /api/status strictly isolates Alice (admin + sub=6) vs Bob (non-admin + sub=42)
    const aliceStatusResp = await handleHttpRequest(
      new Request(`${env.APP_ORIGIN}/api/status`, { headers: { Cookie: aliceCookie } }),
      env,
    );
    const aliceStatus = (await aliceStatusResp.json()) as {
      authenticated: boolean;
      isAdmin: boolean;
      hosts?: Record<string, unknown>;
      homeInfra?: { ownerEmail: string; snapshot: NonNullable<HomeInfraPayload> & { receivedAt: string; derivedState: "operational" } };
      autoCast?: { ownerEmail: string; funnel: { sealedEpisodes: number } };
    };
    expect(aliceStatus.authenticated).toBe(true);
    expect(aliceStatus.isAdmin).toBe(true);
    expect(aliceStatus.hosts).toBeDefined();
    expect(aliceStatus.homeInfra?.ownerEmail).toBe("alice@example.org");
    expect(aliceStatus.homeInfra?.snapshot.collectorHost).toBe("alice-hv-02");
    expect(aliceStatus.autoCast?.funnel.sealedEpisodes).toBe(18);

    // Dynamic topology graph renders Alice's custom topology labels
    const aliceHomeGraph = buildHomeTopologyGraph(aliceStatus.homeInfra!.snapshot);
    expect(aliceHomeGraph.nodes.some((n) => n.label === "Alice 千兆光纤边界")).toBe(true);
    expect(aliceHomeGraph.nodes.some((n) => n.label === "Alice 核心防火墙")).toBe(true);
    const aliceMultiGraph = buildMultiSiteTopologyGraph(aliceStatus.homeInfra!.snapshot);
    expect(aliceMultiGraph.caption).toContain("Alice 主宅核心网");
    expect(aliceMultiGraph.caption).toContain("Alice 创作工作室");

    const bobStatusResp = await handleHttpRequest(
      new Request(`${env.APP_ORIGIN}/api/status`, { headers: { Cookie: bobCookie } }),
      env,
    );
    const bobStatus = (await bobStatusResp.json()) as {
      authenticated: boolean;
      isAdmin: boolean;
      hosts?: unknown;
      billing?: unknown;
      runtimeEnv?: unknown;
      homeInfra?: { ownerEmail: string; snapshot: NonNullable<HomeInfraPayload> & { receivedAt: string; derivedState: "operational" } };
      autoCast?: unknown;
    };
    expect(bobStatus.authenticated).toBe(true);
    expect(bobStatus.isAdmin).toBe(false);
    expect(bobStatus.hosts).toBeUndefined();
    expect(bobStatus.billing).toBeUndefined();
    expect(bobStatus.runtimeEnv).toBeUndefined();
    expect(bobStatus.autoCast).toBeUndefined();
    expect(bobStatus.homeInfra?.ownerEmail).toBe("bob@example.org");
    expect(bobStatus.homeInfra?.snapshot.collectorHost).toBe("bob-nuc");

    // Dynamic auto-discovery graph renders Bob's arbitrary localNodes without starter blueprint mismatch
    const bobHomeGraph = buildHomeTopologyGraph(bobStatus.homeInfra!.snapshot);
    expect(bobHomeGraph.nodes.some((n) => n.label === "Bob Private NAS")).toBe(true);
  });

  it("transparently migrates legacy single-tenant kv_cache snapshots into owner_sub encrypted vault and purges plaintext", async () => {
    const db = createTestD1();
    const env = makeEnv(db, {
      HOME_INFRA_OWNER_EMAIL: "legacy-owner@example.org",
      HOME_INFRA_OWNER_SUB: "99",
      TENANT_VAULT_KEY: "legacy-migration-vault-secret-key!!",
    });

    await setKvCache(
      db,
      "home_infra:snapshot:v1",
      {
        collectorHost: "legacy-r76s",
        collectedAt: "2026-12-10T09:00:00Z",
        receivedAt: "2026-12-10T09:00:05Z",
        derivedState: "operational",
        localNodes: [],
        sites: [],
        backups: [],
      },
      3600,
    );

    const ownerCookie = await issueSignedTestSessionCookie(env, {
      sub: "99",
      email: "legacy-owner@example.org",
      name: "Legacy Owner",
      role: "admin",
    });

    const resp = await handleHttpRequest(
      new Request(`${env.APP_ORIGIN}/api/status`, { headers: { Cookie: ownerCookie } }),
      env,
    );
    const json = (await resp.json()) as {
      homeInfra?: { tenantSub: string; snapshot: { collectorHost: string } | null };
    };
    expect(json.homeInfra?.tenantSub).toBe("99");
    expect(json.homeInfra?.snapshot?.collectorHost).toBe("legacy-r76s");

    const remainingLegacy = await db
      .prepare(`SELECT cache_key FROM kv_cache WHERE cache_key = 'home_infra:snapshot:v1'`)
      .first();
    expect(remainingLegacy).toBeNull();

    const encryptedVault = await db
      .prepare(`SELECT ciphertext FROM tenant_vault_entries WHERE tenant_sub = '99' AND entry_key = 'home_infra:snapshot'`)
      .first<{ ciphertext: string }>();
    expect(encryptedVault?.ciphertext.startsWith("v1.")).toBe(true);
  });

  it("reconciles formal AutoCast series cleanly by splitting in-planning drafts and excluding standalone prototype rows", async () => {
    const db = createTestD1();
    const env = makeEnv(db, {
      TENANT_VAULT_KEY: "autocast-reconcile-vault-secret-key!!",
    });
    const cookie = await issueSignedTestSessionCookie(env, {
      sub: "6",
      email: "creator@example.org",
      name: "Creator",
      role: "admin",
    });

    const tkResp = await handleHttpRequest(
      new Request(`${env.APP_ORIGIN}/api/tenant/tokens`, {
        method: "POST",
        headers: { Origin: env.APP_ORIGIN, Cookie: cookie, "Content-Type": "application/json" },
        body: JSON.stringify({ label: "creator-autocast", scopes: ["autocast"] }),
      }),
      env,
    );
    const { token } = (await tkResp.json()) as { token: string };

    await handleHttpRequest(
      new Request(`${env.APP_ORIGIN}/api/ingest/autocast/production`, {
        method: "POST",
        headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
        body: JSON.stringify({
          collectorHost: "prod-mac",
          collectedAt: "2026-12-10T12:00:00Z",
          summary: {
            totalSeries: 1,
            sealedSeriesCount: 1,
            planningSeriesCount: 1,
            planningEpisodesCount: 6,
            totalPlannedEpisodes: 8,
            totalSealedEpisodes: 2,
            papercutSeries: 1,
            papercutEpisodes: 2,
            t1VividEpisodes: 0,
            collageEpisodes: 0,
            catalogCheckOk: true,
            qualityDebtCount: 0,
          },
          series: [
            {
              seriesId: "asthma_series",
              displayName: "哮喘防治",
              styleId: "paper_collage",
              plannedCount: 2,
              sealedCount: 2,
              episodes: [
                {
                  episodeId: "01",
                  number: 1,
                  title: "第一集",
                  episodeDir: "01_第一集",
                  styleId: "paper_collage",
                  tier: "t1_vivid",
                  videoSha256: "aaaa111122223333",
                  coverSha256: null,
                  hasPackage: true,
                },
                {
                  episodeId: "02",
                  number: 2,
                  title: "第二集",
                  episodeDir: "02_第二集",
                  styleId: "paper_collage",
                  tier: "t1_vivid",
                  videoSha256: "bbbb111122223333",
                  coverSha256: null,
                  hasPackage: true,
                },
              ],
            },
            {
              seriesId: "draft_series",
              displayName: "新立项在研季",
              styleId: "papercut_theatre",
              plannedCount: 6,
              sealedCount: 0,
              episodes: [],
            },
          ],
        }),
      }),
      env,
    );

    await handleHttpRequest(
      new Request(`${env.APP_ORIGIN}/api/ingest/autocast/publish`, {
        method: "POST",
        headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
        body: JSON.stringify({
          collectorHost: "pub-mac",
          collectedAt: "2026-12-10T12:01:00Z",
          account: { name: "CreatorAcct", uid: "u1", inventoryTotal: 100 },
          ledgerSummary: {
            totalLiveRows: 3,
            verifiedRows: 3,
            papercutLiveRows: 1,
            collageLiveRows: 2,
            dupNotes: 0,
            dupEpisodes: 0,
            unresolvedTasks: 0,
            failedTasksRecent: 0,
          },
          queues: {
            pendingFirstPublishCount: 0,
            pendingFirstPublishAuthorized: false,
            pendingFirstPublishItems: [],
            pendingUpdatesCount: 0,
            pendingUpdatesItems: [],
          },
          runner: { state: "idle", logTail: [] },
          gates: {
            screenLocked: false,
            caffeinateActive: false,
            opencliDaemonActive: true,
            batchLockHeld: false,
            queuePaused: false,
            diskFreeGib: 120,
            diskUsedPct: 50,
            load1: 0.8,
          },
          ledgerEntries: [
            {
              seriesDisplayName: "哮喘防治",
              episodeDir: "01_第一集",
              noteId: "n1",
              styleId: "paper_collage",
              status: "verified",
              videoSha256: "aaaa111122223333",
              coverSha256: null,
            },
            {
              seriesDisplayName: "哮喘防治",
              episodeDir: "02_第二集",
              noteId: "n2",
              styleId: "paper_collage",
              status: "verified",
              videoSha256: "bbbb111122223333",
              coverSha256: null,
            },
            {
              seriesDisplayName: "哮喘防治",
              episodeDir: "02_立体剪纸版_技术验证原型",
              noteId: "n_proto",
              styleId: "papercut_theatre",
              status: "verified",
              videoSha256: "cccc111122223333",
              coverSha256: null,
            },
          ],
        }),
      }),
      env,
    );

    const statusResp = await handleHttpRequest(
      new Request(`${env.APP_ORIGIN}/api/status`, { headers: { Cookie: cookie } }),
      env,
    );
    const statusJson = (await statusResp.json()) as {
      autoCast?: {
        overallState: string;
        subheadline: string;
        funnel: {
          totalSeries: number;
          planningSeriesCount?: number;
          planningEpisodesCount?: number;
          sealedEpisodes: number;
          liveTotalEpisodes: number;
          prototypeNotesCount?: number;
        };
      };
    };
    expect(statusJson.autoCast?.overallState).toBe("operational");
    expect(statusJson.autoCast?.funnel.totalSeries).toBe(1);
    expect(statusJson.autoCast?.funnel.planningSeriesCount).toBe(1);
    expect(statusJson.autoCast?.funnel.planningEpisodesCount).toBe(6);
    expect(statusJson.autoCast?.funnel.sealedEpisodes).toBe(2);
    expect(statusJson.autoCast?.funnel.liveTotalEpisodes).toBe(2);
    expect(statusJson.autoCast?.funnel.prototypeNotesCount).toBe(1);
    expect(statusJson.autoCast?.subheadline).not.toContain("立体剪纸");
  });

  it("serves standalone private-probe.py, creates isolated demo snapshots, and validates cloud-targets URLs", async () => {
    const db = createTestD1();
    const env = makeEnv(db);
    const memberCookie = await issueSignedTestSessionCookie(env, {
      sub: "77",
      email: "member77@example.org",
      name: "Member 77",
      role: "member",
    });

    const probeUrl = [env.APP_ORIGIN, "agents", "private-probe.py"].join("/");
    const demoUrl = [env.APP_ORIGIN, "api", "tenant", "demo-snapshot"].join("/");
    const cloudTargetsUrl = [env.APP_ORIGIN, "api", "tenant", "cloud-targets"].join("/");

    const probeResp = await handleHttpRequest(new Request(probeUrl), env);
    expect(probeResp.status).toBe(200);
    const probeText = await probeResp.text();
    expect(probeText).toContain("def handle_install()");

    const demoResp = await handleHttpRequest(
      new Request(demoUrl, {
        method: "POST",
        headers: { Origin: env.APP_ORIGIN, Cookie: memberCookie },
      }),
      env,
    );
    expect(demoResp.status).toBe(200);
    const demoJson = (await demoResp.json()) as {
      ok: boolean;
      homeInfra: { snapshot: { collectorHost: string; localNodes: Array<{ id: string }> } };
    };
    expect(demoJson.ok).toBe(true);
    expect(demoJson.homeInfra.snapshot.collectorHost).toBe("member77-workstation");
    expect(demoJson.homeInfra.snapshot.localNodes.length).toBe(3);

    const invalidProtoResp = await handleHttpRequest(
      new Request(cloudTargetsUrl, {
        method: "PUT",
        headers: { Origin: env.APP_ORIGIN, Cookie: memberCookie, "Content-Type": "application/json" },
        body: JSON.stringify({
          siteName: "Protocol Validation",
          targets: [{ name: "Unsupported Scheme", url: "ftp://files.example.org/pub" }],
        }),
      }),
      env,
    );
    expect(invalidProtoResp.status).toBe(400);
    const invalidJson = (await invalidProtoResp.json()) as { error: string };
    expect(invalidJson.error).toBe("unsafe_or_private_url");
  });

  it("skips global admin push-device onLoginSync when a non-admin OIDC tenant signs in", async () => {
    const db = createTestD1();
    const env = makeEnv(db, {
      OIDC_CLIENT_SECRET: "test-oidc-client-secret",
    });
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
    const b64u = (obj: unknown) => Buffer.from(JSON.stringify(obj)).toString("base64url");

    try {
      async function completeOidcCallbackForRole(role: string, email: string, sub: string) {
        const nowSec = Math.floor(Date.now() / 1000);
        const verifier = "v".repeat(48);
        const state = `st-${sub}`;
        const nonce = `nc-${sub}`;
        const signedTx = await signPayload(
          env.SESSION_SECRET,
          JSON.stringify({
            state,
            nonce,
            codeVerifier: verifier,
            returnTo: "/",
            exp: nowSec + 300,
          }),
        );
        const header = b64u({ alg: "RS256", kid: "k-oidc" });
        const payload = b64u({
          iss: env.OIDC_ISSUER,
          sub,
          aud: env.OIDC_CLIENT_ID,
          iat: nowSec,
          exp: nowSec + 300,
          nonce,
          email,
          role,
        });
        const sig = await crypto.subtle.sign(
          "RSASSA-PKCS1-v1_5",
          kp.privateKey,
          new TextEncoder().encode(`${header}.${payload}`),
        );
        const idToken = `${header}.${payload}.${Buffer.from(sig).toString("base64url")}`;
        expect(await sha256Base64Url(verifier)).toBeTruthy();

        vi.stubGlobal(
          "fetch",
          vi.fn(async (input: RequestInfo | URL) => {
            const url = String(input);
            if (url.endsWith("/.well-known/openid-configuration")) {
              return Response.json({
                issuer: env.OIDC_ISSUER,
                authorization_endpoint: `${env.OIDC_ISSUER}/oauth2/authorize`,
                token_endpoint: `${env.OIDC_ISSUER}/oauth2/token`,
                jwks_uri: `${env.OIDC_ISSUER}/.well-known/jwks.json`,
              });
            }
            if (url.endsWith("/oauth2/token")) {
              return Response.json({
                access_token: `at-${sub}`,
                id_token: idToken,
              });
            }
            if (url.endsWith("/.well-known/jwks.json")) {
              return Response.json({ keys: [{ ...pubJwk, kid: "k-oidc", alg: "RS256" }] });
            }
            return new Response("not found", { status: 404 });
          }),
        );

        const syncCalls: string[] = [];
        const resp = await handleOidcCallback(
          new Request(`${env.APP_ORIGIN}/auth/callback?code=code-${sub}&state=${state}`, {
            headers: { Cookie: `opl_status_oidc_tx=${encodeURIComponent(signedTx)}` },
          }),
          env,
          async (_token, syncEmail) => {
            syncCalls.push(syncEmail);
          },
        );
        expect(resp.status).toBe(302);
        return syncCalls;
      }

      const userSyncCalls = await completeOidcCallbackForRole("user", "customer@example.org", "202");
      expect(userSyncCalls).toEqual([]);

      const adminSyncCalls = await completeOidcCallbackForRole("admin", "operator@example.org", "101");
      expect(adminSyncCalls).toEqual(["operator@example.org"]);
    } finally {
      vi.restoreAllMocks();
    }
  });

  it("aggregates multi-account & multi-topic content matrix inventory and playback metrics without cross-account collisions", async () => {
    const db = createTestD1();
    const env = makeEnv(db, {
      TENANT_VAULT_KEY: "matrix-multi-acct-topic-secret-key-32c!!",
    });
    const cookie = await issueSignedTestSessionCookie(env, {
      sub: "6",
      email: "matrix-owner@example.org",
      name: "Matrix Owner",
      role: "admin",
    });

    const tkResp = await handleHttpRequest(
      new Request(`${env.APP_ORIGIN}/api/tenant/tokens`, {
        method: "POST",
        headers: { Origin: env.APP_ORIGIN, Cookie: cookie, "Content-Type": "application/json" },
        body: JSON.stringify({ label: "matrix-sync", scopes: ["autocast"] }),
      }),
      env,
    );
    const { token } = (await tkResp.json()) as { token: string };

    const prodResp = await handleHttpRequest(
      new Request(`${env.APP_ORIGIN}/api/ingest/autocast/production`, {
        method: "POST",
        headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
        body: JSON.stringify({
          collectorHost: "workshop-mac",
          collectedAt: "2026-12-17T07:00:00Z",
          matrixMeta: {
            matrixId: "opl-ops-content-matrix",
            registeredEngines: ["med-autocast", "opl-slideforge", "opl-image-lab"],
            vault: {
              vaultId: "nas-content-vault",
              totalVaultGib: 11.11,
              freeTib: 41.2,
              studioScratchMib: 0,
              archiveBlueprintsMib: 122.04,
            },
            workshops: [
              {
                workshopId: "WS-MED-01",
                name: "医学动画一车间",
                nameEn: "Med-Animation Workshop 01",
                specialty: "立体剪纸与拼贴科普动画产线",
                specialtyEn: "Papercut & Collage Animation Line",
                accountIds: ["public-health"],
                engines: ["med-autocast"],
                nodeSlot: "SLOT-COMPUTE-A",
                status: "active",
              },
              {
                workshopId: "WS-CLN-02",
                name: "临床循证二车间",
                nameEn: "Clinical Evidence Workshop 02",
                specialty: "临床指南换挡与顶刊RCT产线",
                specialtyEn: "Clinical Guidelines & Landmark RCT Line",
                accountIds: ["clinician-pro"],
                engines: ["med-autocast", "opl-slideforge"],
                nodeSlot: "SLOT-COMPUTE-A",
                status: "planning",
              },
              {
                workshopId: "WS-HUM-03",
                name: "人文通识三车间",
                nameEn: "Humanities & Science Workshop 03",
                specialty: "通识科普图卡与田野影像产线",
                specialtyEn: "General Science Carousels & Fieldwork Line",
                accountIds: ["field-humanities"],
                engines: ["opl-slideforge", "opl-image-lab"],
                nodeSlot: "SLOT-COMPUTE-A",
                status: "active",
              },
            ],
            publishStations: [
              {
                stationId: "PUB-STN-01",
                name: "医学矩阵一号发布台",
                nameEn: "Medical Matrix Publish Station 01",
                accountIds: ["public-health", "clinician-pro"],
                nodeSlot: "SLOT-DISPATCH-A",
              },
              {
                stationId: "PUB-STN-02",
                name: "人文通识二号发布台",
                nameEn: "Humanities Publish Station 02",
                accountIds: ["field-humanities"],
                nodeSlot: "SLOT-DISPATCH-B",
              },
            ],
            accounts: [
              {
                accountId: "public-health",
                displayName: "大众健康剧场",
                displayNameEn: "Public Health Theatre",
                status: "active",
                workshopId: "WS-MED-01",
                publishStationId: "PUB-STN-01",
                primaryPlatform: "xiaohongshu",
                secondaryPlatforms: ["bilibili"],
                audienceLabel: "大众慢病科普",
                audienceLabelEn: "Public Chronic Care",
                engines: ["med-autocast"],
              },
              {
                accountId: "field-humanities",
                displayName: "田野通识笔记",
                displayNameEn: "Fieldwork Humanities Notes",
                status: "active",
                workshopId: "WS-HUM-03",
                publishStationId: "PUB-STN-02",
                primaryPlatform: "xiaohongshu",
                secondaryPlatforms: [],
                audienceLabel: "人文旅行与通识",
                audienceLabelEn: "Humanities & General Science",
                engines: ["opl-slideforge", "opl-image-lab"],
              },
              {
                accountId: "clinician-pro",
                displayName: "临床循证图谱",
                displayNameEn: "Clinical Evidence Atlas",
                status: "planning",
                workshopId: "WS-CLN-02",
                publishStationId: "PUB-STN-01",
                primaryPlatform: "xiaohongshu",
                secondaryPlatforms: ["wechat_channels"],
                audienceLabel: "临床医师循证速览",
                audienceLabelEn: "Clinician Evidence Briefs",
                engines: ["med-autocast", "opl-slideforge"],
                channels: [
                  {
                    channelId: "trials-and-med-ai",
                    title: "顶刊RCT与医学AI",
                    titleEn: "Top-Journal RCTs & Med AI",
                    engineId: "opl-slideforge",
                    mediaKind: "image_carousel",
                  },
                ],
              },
            ],
          },
          summary: {
            totalSeries: 2,
            sealedSeriesCount: 2,
            planningSeriesCount: 1,
            planningEpisodesCount: 4,
            totalPlannedEpisodes: 4,
            totalSealedEpisodes: 4,
            papercutSeries: 2,
            papercutEpisodes: 4,
            t1VividEpisodes: 0,
            collageEpisodes: 0,
            catalogCheckOk: true,
            qualityDebtCount: 0,
            latestWaveQaAvg: 49.0,
          },
          series: [
            {
              seriesId: "cardio_bp",
              displayName: "Hypertension Guide",
              accountId: "public-health",
              engineId: "med-autocast",
              mediaKind: "video",
              topicId: "hypertension",
              topicDomainId: "cardio_cerebrovascular",
              topicDomainLabel: "心脑血管与血压血脂",
              topicDomainLabelEn: "Cardiovascular & Cerebrovascular",
              vaultBytes: 536870912,
              styleId: "papercut_theatre",
              plannedCount: 2,
              sealedCount: 2,
              episodes: [
                {
                  episodeId: "01",
                  number: 1,
                  title: "Morning BP Peak",
                  episodeDir: "01_morning_bp",
                  styleId: "papercut_theatre",
                  tier: "papercut_60s",
                  videoSha256: "1111aaaa2222bbbb",
                  coverSha256: null,
                  hasPackage: true,
                },
                {
                  episodeId: "02",
                  number: 2,
                  title: "Home Cuff Guide",
                  episodeDir: "02_cuff_guide",
                  styleId: "papercut_theatre",
                  tier: "papercut_60s",
                  videoSha256: "2222aaaa3333bbbb",
                  coverSha256: null,
                  hasPackage: true,
                },
              ],
            },
            {
              seriesId: "sleep_circadian",
              displayName: "Circadian Reset",
              accountId: "public-health",
              engineId: "med-autocast",
              mediaKind: "video",
              topicId: "insomnia",
              topicDomainId: "neuro_mental_sleep",
              topicDomainLabel: "神经、情绪与睡眠医学",
              topicDomainLabelEn: "Neurology, Mood & Sleep",
              vaultBytes: 268435456,
              styleId: "papercut_theatre",
              plannedCount: 2,
              sealedCount: 2,
              episodes: [
                {
                  episodeId: "01",
                  number: 1,
                  title: "Melatonin Window",
                  episodeDir: "01_melatonin",
                  styleId: "papercut_theatre",
                  tier: "papercut_60s",
                  videoSha256: "3333aaaa4444bbbb",
                  coverSha256: null,
                  hasPackage: true,
                },
                {
                  episodeId: "02",
                  number: 2,
                  title: "CBT-I Basics",
                  episodeDir: "02_cbti",
                  styleId: "papercut_theatre",
                  tier: "papercut_60s",
                  videoSha256: "4444aaaa5555bbbb",
                  coverSha256: null,
                  hasPackage: true,
                },
              ],
            },
            {
              seriesId: "pro_bp_rct",
              displayName: "Hypertension Guide",
              accountId: "clinician-pro",
              channelId: "trials-and-med-ai",
              engineId: "opl-slideforge",
              mediaKind: "image_carousel",
              topicId: "intensive_bp_rct",
              topicDomainId: "clinical_evidence_ai",
              topicDomainLabel: "临床指南、顶刊RCT与医学AI",
              topicDomainLabelEn: "Clinical Guidelines, RCTs & Medical AI",
              vaultBytes: 0,
              styleId: "clinical_evidence_stage",
              plannedCount: 4,
              sealedCount: 0,
              episodes: [
                {
                  episodeId: "01",
                  number: 1,
                  title: "SPRINT vs STEP Trial",
                  episodeDir: "01_sprint_step",
                  styleId: "clinical_evidence_stage",
                  tier: "papercut_60s",
                  videoSha256: null,
                  coverSha256: null,
                  hasPackage: false,
                },
              ],
            },
          ],
        }),
      }),
      env,
    );
    expect(prodResp.status).toBe(200);
    const prodJson = (await prodResp.json()) as { accountsCount: number; planningSeriesCount: number };
    expect(prodJson.accountsCount).toBe(3);
    expect(prodJson.planningSeriesCount).toBe(1);

    await handleHttpRequest(
      new Request(`${env.APP_ORIGIN}/api/ingest/autocast/publish`, {
        method: "POST",
        headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
        body: JSON.stringify({
          collectorHost: "steward-mac",
          collectedAt: "2026-12-17T07:01:00Z",
          account: {
            accountId: "public-health",
            name: "大众健康剧场",
            nameEn: "Public Health Theatre",
            uid: "u-pub",
            inventoryTotal: 120,
          },
          accountsPublish: {
            "public-health": {
              accountId: "public-health",
              displayName: "大众健康剧场",
              displayNameEn: "Public Health Theatre",
              status: "active",
              inventoryTotal: 120,
              liveRows: 3,
              verifiedRows: 3,
              pendingFirstPublishCount: 1,
              pendingUpdatesCount: 0,
              totalViews: 95000,
              totalCollects: 2850,
              totalLikes: 4100,
              totalRiseFans: 320,
            },
            "clinician-pro": {
              accountId: "clinician-pro",
              displayName: "临床循证图谱",
              displayNameEn: "Clinical Evidence Atlas",
              status: "planning",
              inventoryTotal: 0,
              liveRows: 0,
              verifiedRows: 0,
              pendingFirstPublishCount: 0,
              pendingUpdatesCount: 0,
              totalViews: 0,
              totalCollects: 0,
              totalLikes: 0,
              totalRiseFans: 0,
            },
          },
          ledgerSummary: {
            totalLiveRows: 3,
            verifiedRows: 3,
            papercutLiveRows: 3,
            collageLiveRows: 0,
            dupNotes: 0,
            dupEpisodes: 0,
            unresolvedTasks: 0,
            failedTasksRecent: 0,
          },
          queues: {
            pendingFirstPublishCount: 1,
            pendingFirstPublishAuthorized: true,
            pendingFirstPublishItems: [
              {
                accountId: "public-health",
                kind: "first_publish",
                seriesDisplayName: "Circadian Reset",
                episodeDir: "02_cbti",
                title: "CBT-I Basics",
              },
            ],
            pendingUpdatesCount: 0,
            pendingUpdatesItems: [],
          },
          runner: { state: "idle", logTail: [] },
          gates: {
            screenLocked: false,
            caffeinateActive: true,
            opencliDaemonActive: true,
            batchLockHeld: false,
            queuePaused: false,
            diskFreeGib: 220,
            diskUsedPct: 38,
            load1: 0.6,
          },
          ledgerEntries: [
            {
              accountId: "public-health",
              seriesDisplayName: "Hypertension Guide",
              episodeDir: "01_morning_bp",
              noteId: "n101",
              styleId: "papercut_theatre",
              status: "verified",
              videoSha256: "1111aaaa2222bbbb",
              coverSha256: null,
            },
            {
              accountId: "public-health",
              seriesDisplayName: "Hypertension Guide",
              episodeDir: "02_cuff_guide",
              noteId: "n102",
              styleId: "papercut_theatre",
              status: "verified",
              videoSha256: "2222aaaa3333bbbb",
              coverSha256: null,
            },
            {
              accountId: "public-health",
              seriesDisplayName: "Circadian Reset",
              episodeDir: "01_melatonin",
              noteId: "n201",
              styleId: "papercut_theatre",
              status: "verified",
              videoSha256: "3333aaaa4444bbbb",
              coverSha256: null,
            },
          ],
          metrics: {
            refreshedAt: "2026-12-17T07:00:00Z",
            accountNotesTotal: 120,
            ledgerMatchedNotes: 3,
            totalViews: 95000,
            totalCollects: 2850,
            totalLikes: 4100,
            totalComments: 180,
            totalShares: 620,
            totalRiseFans: 320,
            seriesMetrics: [
              {
                accountId: "public-health",
                seriesDisplayName: "Hypertension Guide",
                noteCount: 2,
                views: 60000,
                collects: 1950,
                likes: 2700,
                comments: 110,
                shares: 400,
                riseFans: 210,
                avgViewTimeSec: 41.2,
              },
              {
                accountId: "public-health",
                seriesDisplayName: "Circadian Reset",
                noteCount: 1,
                views: 35000,
                collects: 900,
                likes: 1400,
                comments: 70,
                shares: 220,
                riseFans: 110,
                avgViewTimeSec: 38.5,
              },
            ],
            topEpisodes: [
              {
                accountId: "public-health",
                seriesDisplayName: "Hypertension Guide",
                episode: "01",
                title: "Morning BP Peak",
                noteId: "n101",
                views: 42000,
                collects: 1400,
                likes: 1900,
                riseFans: 150,
                avgViewTimeSec: 43.0,
              },
            ],
          },
        }),
      }),
      env,
    );

    const statusResp = await handleHttpRequest(
      new Request(`${env.APP_ORIGIN}/api/status`, { headers: { Cookie: cookie } }),
      env,
    );
    const statusJson = (await statusResp.json()) as { autoCast: AutoCastView };
    const ac = statusJson.autoCast;
    expect(ac.matrix).toBeDefined();
    expect(ac.matrix!.accounts.length).toBe(3);
    expect(ac.matrix!.workshops?.length).toBe(3);
    expect(ac.matrix!.publishStations?.length).toBe(2);
    expect(ac.matrix!.topicDomains.length).toBe(3);
    expect(ac.matrix!.registeredEngines).toEqual(["med-autocast", "opl-slideforge", "opl-image-lab"]);

    const pubAcct = ac.matrix!.accounts.find((a) => a.accountId === "public-health")!;
    const proAcct = ac.matrix!.accounts.find((a) => a.accountId === "clinician-pro")!;
    expect(pubAcct.sealedEpisodes).toBe(4);
    expect(pubAcct.liveVerifiedEpisodes).toBe(3);
    expect(pubAcct.stagedPendingEpisodes).toBe(1);
    expect(pubAcct.totalViews).toBe(95000);
    expect(pubAcct.saveRatePct).toBe(3);

    // Ensure clinician-pro's "Hypertension Guide" did NOT collide with public-health's ledger or traffic!
    expect(proAcct.planningSeriesCount).toBe(1);
    expect(proAcct.sealedEpisodes).toBe(0);
    expect(proAcct.liveVerifiedEpisodes).toBe(0);
    expect(proAcct.totalViews).toBe(0);

    // Verify DOM rendering in zh-CN and CJK-free en mode (including pre-launch account drilldown)
    const mockRoot = {
      innerHTML: "",
      querySelector: () => null,
      querySelectorAll: () => [],
    } as unknown as HTMLElement;

    try {
      setUiLocale("zh-CN");
      renderAutoCastPage(
        mockRoot,
        { generatedAt: "2026-12-17T07:02:00Z", autoCast: ac },
        {
          filter: "delivered",
          search: "",
          selectedEpisodeKey: null,
          showPendingQueues: true,
          notice: "",
          selectedAccountId: null,
          selectedTopicDomainId: null,
          topicSort: "views",
        },
        { onStateChange: () => {}, onTestAlert: async () => {} },
      );
      expect(mockRoot.innerHTML).toContain("大众健康剧场");
      expect(mockRoot.innerHTML).toContain("临床循证图谱");
      expect(mockRoot.innerHTML).toContain("WS-MED-01 · 医学动画一车间");
      expect(mockRoot.innerHTML).toContain("WS-HUM-03 · 人文通识三车间");
      expect(mockRoot.innerHTML).toContain("PUB-STN-02 · 人文通识二号发布台");
      expect(mockRoot.innerHTML).toContain("多车间生产总控集群 · OPL-WS-FLEET");
      expect(mockRoot.innerHTML).not.toContain("workshop-mac");
      expect(mockRoot.innerHTML).not.toContain("steward-mac");

      // Verify global English mode renders all workshops & stations with 0 CJK
      setUiLocale("en");
      renderAutoCastPage(
        mockRoot,
        { generatedAt: "2026-12-17T07:02:00Z", autoCast: ac },
        {
          filter: "delivered",
          search: "",
          selectedEpisodeKey: null,
          showPendingQueues: false,
          notice: "",
          selectedAccountId: null,
          selectedTopicDomainId: null,
          topicSort: "views",
        },
        { onStateChange: () => {}, onTestAlert: async () => {} },
      );
      expect(mockRoot.innerHTML).toContain("WS-MED-01 · Med-Animation Workshop 01");
      expect(mockRoot.innerHTML).toContain("PUB-STN-02 · Humanities Publish Station 02");
      expect(mockRoot.innerHTML).toContain("Multi-Workshop Production Cluster · OPL-WS-FLEET");
      expect(mockRoot.innerHTML).not.toMatch(/[\u4e00-\u9fff]/);

      // Drill down into clinician-pro in English mode: auto-reveals planned series, focuses WS-CLN-02, & emits 0 CJK
      renderAutoCastPage(
        mockRoot,
        { generatedAt: "2026-12-17T07:02:00Z", autoCast: ac },
        {
          filter: "delivered",
          search: "",
          selectedEpisodeKey: null,
          showPendingQueues: false,
          notice: "",
          selectedAccountId: "clinician-pro",
          selectedTopicDomainId: null,
          topicSort: "inventory",
        },
        { onStateChange: () => {}, onTestAlert: async () => {} },
      );
      expect(mockRoot.innerHTML).toContain("Clinical Evidence Atlas");
      expect(mockRoot.innerHTML).toContain("Clinical Guidelines, RCTs &amp; Medical AI");
      expect(mockRoot.innerHTML).toContain("Carousel");
      expect(mockRoot.innerHTML).not.toMatch(/[\u4e00-\u9fff]/);
    } finally {
      setUiLocale("zh-CN");
      resetCachedOplLangForTests();
    }
  });

  it("supports open config-driven dashboardContract, dynamic account->workshop/station bindings, split attributes, and unconstrained episode duration/shot inspection", async () => {
    const db = createTestD1();
    const env = makeEnv(db, {
      TENANT_VAULT_KEY: "open-matrix-config-secret-key-32ch!!",
    });
    const cookie = await issueSignedTestSessionCookie(env, {
      sub: "6",
      email: "open-matrix@example.org",
      name: "Open Matrix Owner",
      role: "admin",
    });
    const tkResp = await handleHttpRequest(
      new Request(`${env.APP_ORIGIN}/api/tenant/tokens`, {
        method: "POST",
        headers: { Origin: env.APP_ORIGIN, Cookie: cookie, "Content-Type": "application/json" },
        body: JSON.stringify({ label: "open-matrix-sync", scopes: ["autocast"] }),
      }),
      env,
    );
    const { token } = (await tkResp.json()) as { token: string };

    // Workshops & publishStations omit hardcoded accountIds — bindings on accounts dynamically populate them!
    const prodResp = await handleHttpRequest(
      new Request(`${env.APP_ORIGIN}/api/ingest/autocast/production`, {
        method: "POST",
        headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
        body: JSON.stringify({
          collectorHost: "OPL-WS-FLEET",
          collectedAt: "2026-12-18T00:50:00Z",
          matrixMeta: {
            matrixId: "opl-ops-content-matrix",
            registeredEngines: ["opl-autocast", "med-autocast", "opl-slideforge", "opl-image-lab"],
            dashboardContract: {
              panelTitle: "开放多账号内容产线与分发总控",
              panelTitleEn: "Open Multi-Account Content Production & Dispatch",
              itemUnit: "篇",
              itemUnitEn: "items",
              seriesUnit: "专题",
              seriesUnitEn: "series",
              openAttributes: true,
            },
            workshops: [
              {
                workshopId: "WS-03",
                name: "三号生产车间",
                nameEn: "Production Workshop 03",
                capabilitySummary: "通识长视频剧场与图文多模态流水线",
                capabilitySummaryEn: "Long-Form Theatre & Multimodal Carousel Line",
                engines: ["opl-autocast", "opl-slideforge"],
                nodeSlot: "SLOT-COMPUTE-A",
                status: "active",
                attributes: [
                  {
                    key: "duration_mode",
                    label: "时长策略",
                    labelEn: "Duration Policy",
                    value: "弹性长短片无上限",
                    valueEn: "Flexible Unconstrained",
                  },
                ],
              },
            ],
            publishStations: [
              {
                stationId: "PUB-02",
                name: "二号发布工位",
                nameEn: "Publish Dispatch Station 02",
                capabilitySummary: "独立创作者会话免解锁发布与指标同步",
                capabilitySummaryEn: "Isolated Session Lock-Free Dispatch & Metrics Sync",
                nodeSlot: "SLOT-DISPATCH-B",
              },
            ],
            accounts: [
              {
                accountId: "traveling-anthropologist",
                displayName: "旅行中的人类学家",
                displayNameEn: "The Traveling Anthropologist",
                status: "active",
                statusLabel: "图文与长视频双线运营",
                statusLabelEn: "Carousel & Long-Form Active",
                bindings: {
                  workshopId: "WS-03",
                  publishStationId: "PUB-02",
                  studioIds: ["general-science-video", "humanities-field-notes"],
                },
                attributes: [
                  {
                    key: "visual_style",
                    label: "剧场风格",
                    labelEn: "Visual Style",
                    value: "立体剪纸剧场",
                    valueEn: "3D Papercut Theatre",
                  },
                  {
                    key: "duration_budget",
                    label: "时长规格",
                    labelEn: "Duration Spec",
                    value: "2–5 分钟叙事长片",
                    valueEn: "2–5m Narrative Long-Form",
                  },
                ],
                primaryPlatform: "xiaohongshu",
                secondaryPlatforms: ["wechat_channels"],
                engines: ["opl-autocast", "opl-slideforge"],
              },
            ],
          },
          summary: {
            totalSeries: 1,
            sealedSeriesCount: 1,
            planningSeriesCount: 0,
            planningEpisodesCount: 0,
            totalPlannedEpisodes: 1,
            totalSealedEpisodes: 1,
            papercutSeries: 1,
            papercutEpisodes: 1,
            t1VividEpisodes: 0,
            collageEpisodes: 0,
            catalogCheckOk: true,
            qualityDebtCount: 0,
            latestWaveQaAvg: 49.0,
          },
          series: [
            {
              seriesId: "greek_mythology_papercut_s01",
              displayName: "Greek Mythology S01",
              accountId: "traveling-anthropologist",
              channelId: "general-science-video",
              engineId: "opl-autocast",
              mediaKind: "video",
              topicId: "greek_mythology_origins",
              topicDomainId: "mythology_civilization_history",
              topicDomainLabel: "神话传说与文明史",
              topicDomainLabelEn: "Mythology & History of Civilizations",
              vaultBytes: 18282953,
              styleId: "papercut_theatre",
              plannedCount: 1,
              sealedCount: 1,
              episodes: [
                {
                  episodeId: "01_chaos_prometheus_pandora",
                  number: 1,
                  title: "Chaos, Prometheus & Pandora Pithos",
                  episodeDir: "01_chaos_prometheus_pandora",
                  styleId: "papercut_theatre",
                  tier: "papercut_longform",
                  durationSeconds: 170.62,
                  shotCount: 22,
                  qaScore50: 49.0,
                  videoSha256: "43d95b29d6e85549264025c12e344bde1071665fabd252b558f978cb9723b94b",
                  coverSha256: "19194fafdb94999806675d8bb24f1a8d77064c78d3f61b114488bfd00536c30b",
                  hasPackage: true,
                },
              ],
            },
          ],
        }),
      }),
      env,
    );
    expect(prodResp.status).toBe(200);

    const statusResp = await handleHttpRequest(
      new Request(`${env.APP_ORIGIN}/api/status`, { headers: { Cookie: cookie } }),
      env,
    );
    const { autoCast: ac } = (await statusResp.json()) as { autoCast: AutoCastView };
    expect(ac.matrix?.dashboardContract?.panelTitleEn).toBe("Open Multi-Account Content Production & Dispatch");
    expect(ac.matrix?.workshops?.[0]?.accountIds).toEqual(["traveling-anthropologist"]);
    expect(ac.matrix?.publishStations?.[0]?.accountIds).toEqual(["traveling-anthropologist"]);
    expect(ac.matrix?.accounts[0]?.workshopNameEn).toBe("Production Workshop 03");
    expect(ac.reconciledSeries[0]?.episodes[0]?.durationSeconds).toBe(170.62);
    expect(ac.reconciledSeries[0]?.episodes[0]?.shotCount).toBe(22);

    const mockRoot = {
      innerHTML: "",
      querySelector: () => null,
      querySelectorAll: () => [],
    } as unknown as HTMLElement;

    try {
      setUiLocale("zh-CN");
      renderAutoCastPage(
        mockRoot,
        { generatedAt: "2026-12-18T00:51:00Z", autoCast: ac },
        {
          filter: "delivered",
          search: "",
          selectedEpisodeKey: "traveling-anthropologist::greek_mythology_papercut_s01::01_chaos_prometheus_pandora",
          showPendingQueues: false,
          notice: "",
          selectedAccountId: null,
          selectedTopicDomainId: null,
        },
        { onStateChange: () => {}, onTestAlert: async () => {} },
      );
      expect(mockRoot.innerHTML).toContain("开放多账号内容产线与分发总控");
      expect(mockRoot.innerHTML).toContain("WS-03 · 三号生产车间");
      expect(mockRoot.innerHTML).toContain("PUB-02 · 二号发布工位");
      expect(mockRoot.innerHTML).toContain("立体剪纸剧场");
      expect(mockRoot.innerHTML).toContain("170.6s (2m51s)");
      expect(mockRoot.innerHTML).toContain("22 镜");

      setUiLocale("en");
      renderAutoCastPage(
        mockRoot,
        { generatedAt: "2026-12-18T00:51:00Z", autoCast: ac },
        {
          filter: "delivered",
          search: "",
          selectedEpisodeKey: "traveling-anthropologist::greek_mythology_papercut_s01::01_chaos_prometheus_pandora",
          showPendingQueues: false,
          notice: "",
          selectedAccountId: null,
          selectedTopicDomainId: null,
        },
        { onStateChange: () => {}, onTestAlert: async () => {} },
      );
      expect(mockRoot.innerHTML).toContain("Open Multi-Account Content Production &amp; Dispatch");
      expect(mockRoot.innerHTML).toContain("WS-03 · Production Workshop 03");
      expect(mockRoot.innerHTML).toContain("3D Papercut Theatre");
      expect(mockRoot.innerHTML).toContain("170.6s (2m51s)");
      expect(mockRoot.innerHTML).toContain("22 shots");
      expect(mockRoot.innerHTML).not.toMatch(/[\u4e00-\u9fff]/);
    } finally {
      setUiLocale("zh-CN");
      resetCachedOplLangForTests();
    }
  });

  it("strips raw production.series and publish.ledgerEntries from buildAutoCastView and scopes /api/status payload by ?view=", async () => {
    const { pruneSupersededEmailTenantSpaces, sealTenantJson } = await import("../src/tenant/vault.ts");
    const db = createTestD1();
    const env = makeEnv(db, {
      TENANT_VAULT_KEY: "test-tenant-vault-key-32-bytes-minimum!",
    });

    const nowIso = new Date().toISOString();
    const cookie = await issueSignedTestSessionCookie(env, {
      sub: "77",
      email: "scope@example.org",
      name: "Scope User",
      role: "admin",
    });

    const tokResp = await handleHttpRequest(
      new Request(`${env.APP_ORIGIN}/api/tenant/tokens`, {
        method: "POST",
        headers: { Origin: env.APP_ORIGIN, Cookie: cookie, "Content-Type": "application/json" },
        body: JSON.stringify({ label: "scope-probe", scopes: ["home_infra", "autocast"] }),
      }),
      env,
    );
    const { token } = (await tokResp.json()) as { token: string };

    await handleHttpRequest(
      new Request(`${env.APP_ORIGIN}/api/ingest/home-infra`, {
        method: "POST",
        headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
        body: JSON.stringify({
          collectorHost: "scope-node",
          collectedAt: nowIso,
          localNodes: [{ id: "n1", name: "N1", category: "pve", ip: "192.0.2.5", ok: true, state: "operational", summary: "ok" }],
          sites: [],
          backups: [],
        }),
      }),
      env,
    );

    await handleHttpRequest(
      new Request(`${env.APP_ORIGIN}/api/ingest/autocast/production`, {
        method: "POST",
        headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
        body: JSON.stringify({
          collectorHost: "ac-prod",
          collectedAt: nowIso,
          summary: { totalSeries: 1, totalPlannedEpisodes: 2, totalSealedEpisodes: 2, catalogCheckOk: true, qualityDebtCount: 0 },
          series: [
            {
              seriesId: "s01",
              displayName: "Series One",
              styleId: "papercut_theatre",
              plannedCount: 2,
              sealedCount: 2,
              episodes: [
                { episodeId: "01", episodeDir: "01_ep", number: 1, title: "Ep 1", styleId: "papercut_theatre", tier: "t1_vivid", hasPackage: true, videoSha256: "aaaa1111bbbb2222", coverSha256: null },
                { episodeId: "02", episodeDir: "02_ep", number: 2, title: "Ep 2", styleId: "papercut_theatre", tier: "t1_vivid", hasPackage: true, videoSha256: "cccc3333dddd4444", coverSha256: null },
              ],
            },
          ],
        }),
      }),
      env,
    );

    await handleHttpRequest(
      new Request(`${env.APP_ORIGIN}/api/ingest/autocast/publish`, {
        method: "POST",
        headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
        body: JSON.stringify({
          collectorHost: "ac-pub",
          collectedAt: nowIso,
          account: { accountId: "default", name: "Main", platform: "xiaohongshu", inventoryTotal: 2 },
          runner: { state: "idle", batchLabel: null, activeScript: null, currentItem: null, updatedAt: nowIso },
          gates: { screenLocked: false, caffeinateActive: false, opencliDaemonActive: true },
          queues: { pendingFirstPublishCount: 0, pendingFirstPublishItems: [], pendingUpdatesCount: 0, pendingUpdatesItems: [] },
          ledgerSummary: { totalLiveRows: 2, verifiedRows: 2, staleRows: 0, dupNotes: 0, dupEpisodes: 0, unresolvedTasks: 0 },
          ledgerEntries: [
            { seriesDisplayName: "Series One", episodeDir: "01_ep", title: "Ep 1", sha256: "aaaa1111bbbb2222", status: "published" },
            { seriesDisplayName: "Series One", episodeDir: "02_ep", title: "Ep 2", sha256: "cccc3333dddd4444", status: "published" },
          ],
        }),
      }),
      env,
    );

    // 1. Default omitted ?view= returns both homeInfra & autoCast (backward compatible) with raw series/ledgerEntries stripped
    const defaultResp = await handleHttpRequest(
      new Request(`${env.APP_ORIGIN}/api/status?days=90`, { headers: { Cookie: cookie } }),
      env,
    );
    const defaultJson = (await defaultResp.json()) as {
      homeInfra?: HomeInfraView;
      autoCast?: AutoCastView;
      privateSpacesSummary?: { homeInfra?: { onlineNodes: number; totalNodes: number }; autoCast?: { liveTotalEpisodes: number; sealedEpisodes: number } };
    };
    expect(defaultJson.homeInfra).toBeDefined();
    expect(defaultJson.autoCast).toBeDefined();
    expect(defaultJson.autoCast?.production?.series).toEqual([]);
    expect(defaultJson.autoCast?.publish?.ledgerEntries).toEqual([]);
    expect(defaultJson.autoCast?.reconciledSeries.length).toBe(1);
    expect(defaultJson.autoCast?.reconciledSeries[0]?.episodes.length).toBe(2);
    expect(defaultJson.privateSpacesSummary?.homeInfra?.totalNodes).toBe(1);
    expect(defaultJson.privateSpacesSummary?.autoCast?.liveTotalEpisodes).toBe(2);

    // 2. ?view=status omits heavy homeInfra & autoCast payloads and preserves lightweight privateSpacesSummary
    const statusViewResp = await handleHttpRequest(
      new Request(`${env.APP_ORIGIN}/api/status?days=90&view=status`, { headers: { Cookie: cookie } }),
      env,
    );
    const statusViewJson = (await statusViewResp.json()) as typeof defaultJson;
    expect(statusViewJson.homeInfra).toBeUndefined();
    expect(statusViewJson.autoCast).toBeUndefined();
    expect(statusViewJson.privateSpacesSummary?.homeInfra?.onlineNodes).toBe(1);
    expect(statusViewJson.privateSpacesSummary?.autoCast?.sealedEpisodes).toBe(2);

    // 3. ?view=home-infra includes homeInfra only; ?view=autocast includes autoCast only
    const hiResp = await handleHttpRequest(
      new Request(`${env.APP_ORIGIN}/api/status?days=90&view=home-infra`, { headers: { Cookie: cookie } }),
      env,
    );
    const hiJson = (await hiResp.json()) as typeof defaultJson;
    expect(hiJson.homeInfra).toBeDefined();
    expect(hiJson.autoCast).toBeUndefined();
    expect(hiJson.privateSpacesSummary?.autoCast?.liveTotalEpisodes).toBe(2);

    const acResp = await handleHttpRequest(
      new Request(`${env.APP_ORIGIN}/api/status?days=90&view=autocast`, { headers: { Cookie: cookie } }),
      env,
    );
    const acJson = (await acResp.json()) as typeof defaultJson;
    expect(acJson.autoCast).toBeDefined();
    expect(acJson.homeInfra).toBeUndefined();
    expect(acJson.privateSpacesSummary?.homeInfra?.onlineNodes).toBe(1);

    // 4. Vault v2 gzip compression shrinks >10KB payloads and coexists with legacy v1 payloads
    const bigPayload = {
      items: Array.from({ length: 200 }, (_, i) => ({
        id: `series_${i}`,
        title: "Repeated structured telemetry payload entry for compression benchmark",
        sha: "0123456789abcdef0123456789abcdef",
      })),
    };
    const sealedV2 = await sealTenantJson(env, "77", "bench:big", bigPayload);
    expect(sealedV2.startsWith("v2.")).toBe(true);
    expect(sealedV2.length).toBeLessThan(JSON.stringify(bigPayload).length / 4);
    expect(await openTenantJson<typeof bigPayload>(env, "77", "bench:big", sealedV2)).toEqual(bigPayload);

    // Construct legacy v1 payload manually & verify backward-compatible openTenantJson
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
        { name: "AES-GCM", iv, additionalData: enc.encode("v1:77:legacy:key") },
        aesKey,
        enc.encode(JSON.stringify({ legacy: true })),
      ),
    );
    const toB64Url = (u: Uint8Array) => Buffer.from(u).toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
    const sealedV1 = `v1.${toB64Url(iv)}.${toB64Url(legacyCt)}`;
    expect(await openTenantJson<{ legacy: boolean }>(env, "77", "legacy:key", sealedV1)).toEqual({ legacy: true });

    // 5. pruneSupersededEmailTenantSpaces deletes stale email:* rows with OIDC successor & no tokens, while keeping token-bound or sole email:* rows
    await db
      .prepare(
        `INSERT INTO tenant_spaces (tenant_sub, tenant_email, display_name, stale_threshold_minutes, autocast_stale_minutes, alerts_enabled, created_at, updated_at)
         VALUES ('email:scope@example.org', 'scope@example.org', '', 15, 20, 1, ?1, ?1),
                ('email:solo@example.org', 'solo@example.org', '', 15, 20, 1, ?1, ?1)`,
      )
      .bind(nowIso)
      .run();
    await db
      .prepare(
        `INSERT INTO tenant_vault_entries (tenant_sub, entry_key, ciphertext, updated_at, expires_at)
         VALUES ('email:scope@example.org', 'autocast:pub', 'v1.dead.beef', ?1, '2099-01-01T00:00:00Z'),
                ('email:solo@example.org', 'autocast:pub', 'v1.keep.alive', ?1, '2099-01-01T00:00:00Z')`,
      )
      .bind(nowIso)
      .run();

    const prunedCount = await pruneSupersededEmailTenantSpaces(db);
    expect(prunedCount).toBe(1);
    const staleRow = await db
      .prepare(`SELECT 1 AS ok FROM tenant_vault_entries WHERE tenant_sub = 'email:scope@example.org'`)
      .first();
    expect(staleRow).toBeNull();
    const soloRow = await db
      .prepare(`SELECT 1 AS ok FROM tenant_vault_entries WHERE tenant_sub = 'email:solo@example.org'`)
      .first<{ ok: number }>();
    expect(soloRow?.ok).toBe(1);
    const activeOidcRow = await db
      .prepare(`SELECT COUNT(*) AS cnt FROM tenant_vault_entries WHERE tenant_sub = '77'`)
      .first<{ cnt: number }>();
    expect((activeOidcRow?.cnt ?? 0) >= 2).toBe(true);
  });

  it("renders 64-bit NAS vault free/total TiB, unified 2x2 account profiles, cognitive jump nav without raw engine dump, and 24-series pagination + search bypass", async () => {
    const db = createTestD1();
    const env = makeEnv(db, {
      TENANT_VAULT_KEY: "cognitive-ia-vault-secret-key-32ch!!",
    });
    const cookie = await issueSignedTestSessionCookie(env, {
      sub: "6",
      email: "ia-owner@example.org",
      name: "IA Owner",
      role: "admin",
    });
    const tkResp = await handleHttpRequest(
      new Request(`${env.APP_ORIGIN}/api/tenant/tokens`, {
        method: "POST",
        headers: { Origin: env.APP_ORIGIN, Cookie: cookie, "Content-Type": "application/json" },
        body: JSON.stringify({ label: "ia-sync", scopes: ["autocast"] }),
      }),
      env,
    );
    const { token } = (await tkResp.json()) as { token: string };

    const bulkSeries = Array.from({ length: 28 }, (_, idx) => {
      const n = String(idx + 1).padStart(2, "0");
      return {
        seriesId: `series_${n}`,
        displayName: `Cognitive Topic ${n}`,
        accountId: "acct-alpha",
        engineId: "med-autocast",
        mediaKind: "video",
        topicId: `topic_${n}`,
        topicDomainId: "cardio_cerebrovascular",
        topicDomainLabel: "心脑血管与血压血脂",
        topicDomainLabelEn: "Cardiovascular & Cerebrovascular",
        vaultBytes: 104857600,
        styleId: "papercut_theatre",
        plannedCount: 1,
        sealedCount: 1,
        episodes: [
          {
            episodeId: "01",
            number: 1,
            title: `Episode Title ${n}`,
            episodeDir: `01_ep_${n}`,
            styleId: "papercut_theatre",
            tier: "papercut_60s",
            videoSha256: `sha256_${n}_111122223333`,
            coverSha256: null,
            hasPackage: true,
          },
        ],
      };
    });

    await handleHttpRequest(
      new Request(`${env.APP_ORIGIN}/api/ingest/autocast/production`, {
        method: "POST",
        headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
        body: JSON.stringify({
          collectorHost: "OPL-WS-FLEET",
          collectedAt: "2026-12-18T18:00:00Z",
          matrixMeta: {
            matrixId: "opl-ops-content-matrix",
            registeredEngines: ["opl-autocast", "med-autocast", "opl-slideforge", "opl-image-lab", "opl-bookforge", "custom-bundle"],
            vault: {
              vaultId: "nas-content-vault",
              totalVaultGib: 11.58,
              freeTib: 35.08,
              totalTib: 54.55,
              studioScratchMib: 0,
              archiveBlueprintsMib: 120.0,
            },
            accounts: [
              {
                accountId: "acct-alpha",
                displayName: "一号主讲账号",
                displayNameEn: "Host Alpha",
                status: "active",
                primaryPlatform: "xiaohongshu",
                secondaryPlatforms: ["bilibili"],
                audienceLabel: "大众健康读者",
                audienceLabelEn: "Public Health Readers",
                engines: ["med-autocast"],
              },
              {
                accountId: "acct-beta",
                displayName: "二号主讲账号",
                displayNameEn: "Host Beta",
                status: "planning",
                primaryPlatform: "xiaohongshu",
                secondaryPlatforms: [],
                engines: ["med-autocast"],
                attributes: [
                  { key: "persona_voice", label: "形象与音色", labelEn: "Persona & Voice", value: "Beta · 临床音色", valueEn: "Beta · Clinical Voice" },
                  { key: "content_focus", label: "内容定位", labelEn: "Content Focus", value: "指南速览", valueEn: "Guideline Briefs" },
                  { key: "target_audience", label: "目标受众", labelEn: "Audience", value: "青年医师", valueEn: "Junior Clinicians" },
                  { key: "animation_spec", label: "动画制式", labelEn: "Animation Spec", value: "2.5D 立体剪纸剧场", valueEn: "2.5D Papercut Theatre" },
                ],
              },
            ],
          },
          summary: {
            totalSeries: 28,
            sealedSeriesCount: 28,
            planningSeriesCount: 0,
            planningEpisodesCount: 0,
            totalPlannedEpisodes: 28,
            totalSealedEpisodes: 28,
            papercutSeries: 28,
            papercutEpisodes: 28,
            t1VividEpisodes: 0,
            collageEpisodes: 0,
            catalogCheckOk: true,
            qualityDebtCount: 0,
          },
          series: bulkSeries,
        }),
      }),
      env,
    );

    const statusResp = await handleHttpRequest(
      new Request(`${env.APP_ORIGIN}/api/status?view=autocast`, { headers: { Cookie: cookie } }),
      env,
    );
    const { autoCast: ac } = (await statusResp.json()) as { autoCast: AutoCastView };
    expect(ac.matrix?.vault?.freeTib).toBe(35.08);
    expect(ac.matrix?.vault?.totalTib).toBe(54.55);

    const mockRoot = {
      innerHTML: "",
      querySelector: () => null,
      querySelectorAll: () => [],
    } as unknown as HTMLElement;

    try {
      setUiLocale("zh-CN");
      renderAutoCastPage(
        mockRoot,
        { generatedAt: "2026-12-18T18:01:00Z", autoCast: ac },
        {
          filter: "delivered",
          search: "",
          selectedEpisodeKey: null,
          showPendingQueues: false,
          notice: "",
          selectedAccountId: null,
          selectedTopicDomainId: null,
        },
        { onStateChange: () => {}, onTestAlert: async () => {} },
      );

      // (a) 64-bit NAS vault free / total TiB
      expect(mockRoot.innerHTML).toContain("NAS 媒体金库 11.58 GiB（余 35.1 / 54.5 TiB）");
      // (b) Cognitive quick-jump bar present & zero raw engine dump in overview
      expect(mockRoot.innerHTML).toContain("快速定位：");
      expect(mockRoot.innerHTML).not.toContain("注册引擎");
      expect(mockRoot.innerHTML).not.toContain("opl-bookforge");
      // (c) Standardized 4-attribute (2x2) profile on both accounts (8 total .ac-attr-item cells)
      const attrMatches = mockRoot.innerHTML.match(/class="ac-attr-item"/g) ?? [];
      expect(attrMatches.length).toBe(8);
      expect(mockRoot.innerHTML).toContain("2.5D 立体剪纸剧场");
      // (d) Default 24-series pagination cap
      const seriesCardMatches = mockRoot.innerHTML.match(/class="ac-series-card\b/g) ?? [];
      expect(seriesCardMatches.length).toBe(24);
      expect(mockRoot.innerHTML).toContain("展开全部 28 个专题");
      expect(mockRoot.innerHTML).not.toContain("Cognitive Topic 28");

      // Search bypasses 24-card pagination cap immediately & Episode Inspector still shows engineId
      renderAutoCastPage(
        mockRoot,
        { generatedAt: "2026-12-18T18:01:00Z", autoCast: ac },
        {
          filter: "delivered",
          search: "Topic 28",
          selectedEpisodeKey: "acct-alpha::series_28::01",
          showPendingQueues: false,
          notice: "",
          selectedAccountId: null,
          selectedTopicDomainId: null,
        },
        { onStateChange: () => {}, onTestAlert: async () => {} },
      );
      expect(mockRoot.innerHTML).toContain("Cognitive Topic 28");
      expect(mockRoot.innerHTML).toContain("med-autocast");

      // English locale parity check
      setUiLocale("en");
      renderAutoCastPage(
        mockRoot,
        { generatedAt: "2026-12-18T18:01:00Z", autoCast: ac },
        {
          filter: "delivered",
          search: "",
          selectedEpisodeKey: null,
          showPendingQueues: false,
          notice: "",
          selectedAccountId: null,
          selectedTopicDomainId: null,
        },
        { onStateChange: () => {}, onTestAlert: async () => {} },
      );
      expect(mockRoot.innerHTML).toContain("NAS Media Vault 11.58 GiB (35.1 / 54.5 TiB free)");
      expect(mockRoot.innerHTML).toContain("Show All 28 Series (Showing Top 24)");
      expect(mockRoot.innerHTML).not.toContain("Registered Engines");
      expect(mockRoot.innerHTML).not.toMatch(/[\u4e00-\u9fff]/);
    } finally {
      setUiLocale("zh-CN");
      resetCachedOplLangForTests();
    }
  });

  it("ingests live-floor telemetry with SM-R4 monotonic collectedAt guard, serves delta endpoint, and renders 7-stage Live Factory Floor cleanly in zh-CN and en", async () => {
    const db = createTestD1();
    const env = makeEnv(db, {
      TENANT_VAULT_KEY: "live-floor-vault-secret-key-32ch!!",
    });
    const ownerMail = ["floor-owner", "tenant-test"].join("@");
    const cookie = await issueSignedTestSessionCookie(env, {
      sub: "88",
      email: ownerMail,
      name: "Floor Owner",
      role: "admin",
    });
    const tkResp = await handleHttpRequest(
      new Request(`${env.APP_ORIGIN}/api/tenant/tokens`, {
        method: "POST",
        headers: { Origin: env.APP_ORIGIN, Cookie: cookie, "Content-Type": "application/json" },
        body: JSON.stringify({ label: "floor-pulse", scopes: ["autocast"] }),
      }),
      env,
    );
    const { token } = (await tkResp.json()) as { token: string };

    const makePulse = (collectedAt: string, remakeDone: number) => ({
      schema: "opl.autocast_live_floor.v1",
      collectorHost: "OPL-WS-FLEET",
      collectedAt,
      localSsePort: 18926,
      activeWorkCount: 14,
      guardian: {
        online: true,
        vaultMounted: true,
        uptimeSeconds: 1840,
        managedPoolsTotal: 6,
        poolsRunning: 6,
        poolsCompleted: 0,
        totalAutoHeals: 2,
        lastHealSummary: "已自动拉起 24fps 渲染池",
        lastHealSummaryEn: "Auto-healed 24fps render pool",
      },
      workloads: {
        remake: {
          total: 322,
          completed: remakeDone,
          inFlight: 9,
          remaining: 322 - remakeDone,
          etaLabel: "预计 22:29 全部封存",
          etaLabelEn: "ETA 22:29 CST",
          reason: "升级 v2.2 立体剪纸剧场并消除静态画面",
          reasonEn: "Upgrade to v2.2 papercut theatre",
        },
        newProd: {
          total: 379,
          completed: 270,
          inFlight: 6,
          remaining: 109,
          etaLabel: "S39 / S45 收尾封存中",
          etaLabelEn: "S39 / S45 sealing",
          note: "长线专题排产中",
          noteEn: "Long-horizon series active",
        },
        inPlaceUpdate: {
          total: 230,
          completed: 20,
          readyOnVault: 102,
          inFlight: 1,
          remaining: 210,
          etaLabel: "PUB-03 优先替换线上视频",
          etaLabelEn: "PUB-03 prioritizes in-place swaps",
          note: "保留原笔记赞藏数据",
          noteEn: "Preserves live note engagement",
        },
        newPublish: {
          totalQueued: 545,
          dailyQuotaPerAccount: 50,
          activeAccounts: 2,
          todayDate: "2026-12-21",
          allQuotasFull: false,
          combinedTodayPublished: 73,
          combinedDailyQuota: 100,
          combinedTodayRemaining: 27,
          nextWindowIso: "2026-12-22T00:06:30+08:00",
          nextWindowLabel: "今日首发进行中：已发 73/100（余 27 条连发中）",
          nextWindowLabelEn: "Today's batch active: 73/100 sent (27 sending)",
          subItems: [
            "人类学家 今日首发：28 / 50 集（余 22 · 储备 125）",
            "Dr.咩 今日首发：45 / 50 集（余 5 · 储备 420）",
          ],
          subItemsEn: [
            "Anthropologist today: 28 / 50 eps (22 left · 125 queued)",
            "Dr. Mie today: 45 / 50 eps (5 left · 420 queued)",
          ],
        },
      },
      stages: [
        { id: "S1", index: 1, name: "剧本与分镜", nameEn: "Storyboard", activeCount: 1, completedToday: 270, capacitySlots: 6, detail: "五幕剧场分镜", detailEn: "5-act storyboard" },
        { id: "S2", index: 2, name: "双卡语音合成", nameEn: "Dual-CUDA TTS", activeCount: 2, completedToday: 89, capacitySlots: 3, detail: "双卡合成", detailEn: "Dual-GPU TTS" },
        { id: "S3", index: 3, name: "混音与字幕", nameEn: "LUFS Mix", activeCount: 1, completedToday: 180, capacitySlots: 6, detail: "-15 LUFS", detailEn: "-15 LUFS" },
        { id: "S4", index: 4, name: "24fps 渲染", nameEn: "24fps Render", activeCount: 9, completedToday: remakeDone, capacitySlots: 13, detail: "三机 13 槽", detailEn: "13-slot farm" },
        { id: "S5", index: 5, name: "50 分质检", nameEn: "50pt QA", activeCount: 2, completedToday: remakeDone, capacitySlots: 4, detail: "运动门禁", detailEn: "Motion gate" },
        { id: "S6", index: 6, name: "金库封存", nameEn: "Vault Seal", activeCount: 1, completedToday: remakeDone, capacitySlots: 4, detail: "原子封存", detailEn: "Atomic seal" },
        { id: "S7", index: 7, name: "免抢焦点分发", nameEn: "PUB-03 Dispatch", activeCount: 1, completedToday: 20, capacitySlots: 3, detail: "独立发布机", detailEn: "Dedicated publish host" },
      ],
      nodes: [
        {
          nodeId: "WS-4090",
          title: "WS-4090 · 旗舰语音与 6 槽渲染站",
          titleEn: "WS-4090 · Primary CUDA & 6-Slot Render Bay",
          role: "双分片合成与渲染",
          roleEn: "2-shard TTS & LAN render",
          chipLabel: "RTX 4090 · 24G",
          online: true,
          state: "operational" as const,
          busySlots: 5,
          totalSlots: 6,
          voiceBusy: 2,
          voiceTotal: 2,
          cpuLoad1: 6.4,
          memUsedGib: 22.5,
          memTotalGib: 64.0,
          gpuUtilPct: 84.0,
          vramUsedMib: 18420,
          vramTotalMib: 24564,
          tempC: 63,
          powerW: 295,
          activeTaskSummary: "常驻 opl-renderd 在线 · 渲染工位 5/6 · AI 配音分片 2/2",
          activeTaskSummaryEn: "Persistent opl-renderd · render 5/6 · voice 2/2 shards",
          slotLabels: ["渲染 1", "配音槽 1"],
          slotItems: [
            {
              slotLabel: "渲染 1",
              slotLabelEn: "Render 1",
              busy: true,
              accountLabel: "旅行中的人类学家",
              accountLabelEn: "Traveling Anthropologist",
              episodeTitle: "《医学人类学第一季》第03集",
              episodeTitleEn: "Medical Anthropology S01 · Ep 03",
              actionLabel: "④ 渲染动画画面",
              actionLabelEn: "4 · Render Animation",
              elapsedSec: 12,
            },
            {
              slotLabel: "配音槽 1",
              slotLabelEn: "Voice 1",
              busy: true,
              accountLabel: "Dr.咩",
              accountLabelEn: "Dr. Mie",
              episodeTitle: "《脂肪肝》第03集",
              episodeTitleEn: "Fatty Liver S01 · Ep 03",
              actionLabel: "② AI 配音生成",
              actionLabelEn: "2 · AI Voiceover",
              elapsedSec: 9,
            },
          ],
        },
      ],
      workerPools: [
        {
          poolId: "pool_ws4090_stage2",
          label: "RTX 4090 局域网重制池",
          labelEn: "RTX 4090 Home-LAN Remake Pool",
          nodeId: "WS-4090",
          category: "remake" as const,
          state: "running",
          workers: 6,
          completedCount: remakeDone,
          totalCount: 322,
          restartCount: 1,
          currentStageId: "S4",
          heartbeatAgeSec: 2,
          detail: "运行中",
          detailEn: "Active",
        },
      ],
      activeEpisodes: [
        {
          key: "traveling-anthropologist:medical_anthro_s01:03_placebo",
          accountId: "traveling-anthropologist",
          accountLabel: "旅行中的人类学家",
          accountLabelEn: "Traveling Anthropologist",
          // Deliberately omit seriesTitleEn/episodeTitleEn to verify zero-CJK fallback in English mode!
          seriesTitle: "医学人类学第一季",
          episodeTitle: "第03集 安慰剂的文化仪式",
          category: "remake" as const,
          nodeId: "WS-4090",
          stageIndex: 4,
          stageId: "S4",
          status: "running",
          qaScore50: 49.8,
          motionL1: 0.042,
          shotCount: 18,
          f0Hz: 116.4,
          lufs: -15.0,
          videoSha12: "a1b2c3d4e5f6",
          heartbeatAgeSec: 3,
          detail: "24fps 立体剪纸渲染中",
          detailEn: "Rendering 24fps papercut theatre",
        },
      ],
      premiereSchedule: [
        {
          dayKey: "2026-12-21:traveling-anthropologist",
          isoDate: "2026-12-21",
          dayOffset: 0,
          dateLabel: "12月21日 · 今晚 00:06 首发",
          dateLabelEn: "Dec 21 · Next 00:06 Premiere",
          accountId: "traveling-anthropologist",
          accountLabel: "旅行中的人类学家",
          accountLabelEn: "Traveling Anthropologist",
          episodeCount: 50,
          cumulativeAfter: 50,
          accountTotalQueued: 153,
          seriesSummary: "《舌尖上的活化石 V》 × 6集",
          seriesSummaryEn: "Linguistic Anthropology S05 x6",
          firstEpisodeTitle: "《舌尖上的活化石 V》第01集 · 为什么北方民族不敢直呼熊的真名",
          firstEpisodeTitleEn: "Linguistic Anthropology S05 · Ep 01 Taboo of Bear Name",
          lastEpisodeTitle: "《走错片场的漂流瓶》第05集",
          lastEpisodeTitleEn: "Out of Place Drifters S01 · Ep 05",
          seriesBreakdown: ["《舌尖上的活化石 V》 × 6集"],
          seriesBreakdownEn: ["Linguistic Anthropology S05 x6"],
        },
      ],
      inPlaceSchedule: [
        {
          waveId: "inplace_w1_carousel_ready",
          order: 1,
          accountLabel: "旅行中的人类学家",
          accountLabelEn: "Traveling Anthropologist",
          mediaLabel: "图文笔记换新",
          mediaLabelEn: "Carousel Swap",
          waveTitle: "第 1 波 · 历史图文 6 页立体剪纸现成池",
          waveTitleEn: "Wave 1 · 6-Slide Papercut Carousel Ready Pool",
          seriesSummary: "城市史与饮食人类学",
          seriesSummaryEn: "Urban history & food anthropology",
          total: 298,
          completed: 208,
          readyOnVault: 90,
          remaining: 90,
          status: "swapping_now",
          statusLabel: "正在后台持续换新",
          statusLabelEn: "Swapping in Background",
          machineLabel: "MacBook Pro Core i9 · 独立发布工作站",
          machineLabelEn: "MacBook Pro Core i9 · Publish Workstation",
          etaLabel: "12月21日白天换完",
          etaLabelEn: "Est. Dec 21 daytime",
        },
      ],
      alerts: [
        {
          id: "milestone_myth_84_done",
          level: "milestone",
          title: "完工播报：《神话背后的真实历史》全 14 季 84 集新动画已 100% 完工入库",
          titleEn: "Milestone Reached: All 14 Mythology Seasons (84/84 Eps) Finished & Queued",
          detail: "已排入自动首发日程表",
          detailEn: "Scheduled in daily-50 premiere calendar",
        },
      ],
    });

    // 1. Push fresh snapshot T2
    const ingestFresh = await handleHttpRequest(
      new Request(`${env.APP_ORIGIN}/api/ingest/autocast/live-floor`, {
        method: "POST",
        headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
        body: JSON.stringify(makePulse("2026-12-20T11:00:15Z", 174)),
      }),
      env,
    );
    expect(ingestFresh.status).toBe(200);
    const freshBody = (await ingestFresh.json()) as { ok: boolean; ignoredStale: boolean; activeWorkCount: number };
    expect(freshBody.ok).toBe(true);
    expect(freshBody.ignoredStale).toBe(false);
    expect(freshBody.activeWorkCount).toBe(14);

    // 2. Push out-of-order older snapshot T1 -> SM-R4 must ignore without overwriting 174 with 150!
    const ingestStale = await handleHttpRequest(
      new Request(`${env.APP_ORIGIN}/api/ingest/autocast/live-floor`, {
        method: "POST",
        headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
        body: JSON.stringify(makePulse("2026-12-20T11:00:02Z", 150)),
      }),
      env,
    );
    expect(ingestStale.status).toBe(200);
    const staleBody = (await ingestStale.json()) as { ok: boolean; ignoredStale: boolean };
    expect(staleBody.ignoredStale).toBe(true);

    // 3. Delta endpoint returns T2 (completed = 174)
    const deltaResp = await handleHttpRequest(
      new Request(`${env.APP_ORIGIN}/api/tenant/autocast/live-floor`, {
        method: "GET",
        headers: { Cookie: cookie },
      }),
      env,
    );
    expect(deltaResp.status).toBe(200);
    const deltaDoc = (await deltaResp.json()) as {
      ok: boolean;
      liveFloor: { workloads: { remake: { completed: number } } };
    };
    expect(deltaDoc.ok).toBe(true);
    expect(deltaDoc.liveFloor.workloads.remake.completed).toBe(174);

    // 4. Render Live Factory Floor in zh-CN & en
    const statusResp = await handleHttpRequest(
      new Request(`${env.APP_ORIGIN}/api/status?days=30&include=autocast`, {
        headers: { Cookie: cookie },
      }),
      env,
    );
    const statusJson = (await statusResp.json()) as { autoCast: AutoCastView };
    expect(statusJson.autoCast.liveFloor?.workloads.remake.completed).toBe(174);

    const mockRoot = {
      innerHTML: "",
      querySelector: () => null,
      querySelectorAll: () => [],
    } as unknown as HTMLElement;

    try {
      setUiLocale("zh-CN");
      renderAutoCastPage(
        mockRoot,
        { generatedAt: "2026-12-20T11:00:20Z", autoCast: statusJson.autoCast },
        {
          filter: "delivered",
          search: "",
          selectedEpisodeKey: null,
          showPendingQueues: false,
          notice: "",
          viewMode: "factory",
          liveTransport: "local_sse",
          selectedLiveEpisodeKey: "traveling-anthropologist:medical_anthro_s01:03_placebo",
        },
        { onStateChange: () => {}, onTestAlert: async () => {} },
      );
      expect(mockRoot.innerHTML).toContain("本机实时直连 · 每秒自动刷新");
      expect(mockRoot.innerHTML).toContain("3 · 已发笔记换新");
      expect(mockRoot.innerHTML).not.toContain("3 · 已发笔记换新（保留原点赞收藏）");
      expect(mockRoot.innerHTML).toContain("今日已发 73/100");
      expect(mockRoot.innerHTML).toContain("28 / 50 集");
      expect(mockRoot.innerHTML).toContain("渲染 5/6");
      expect(mockRoot.innerHTML).toContain("配音 2/2");
      expect(mockRoot.innerHTML).toContain("今日待续发");
      expect(mockRoot.innerHTML).toContain("data-tip-body=");
      expect(mockRoot.innerHTML).toContain("7 个制作环节实时分布");
      expect(mockRoot.innerHTML).toContain("医学人类学第一季");
      expect(mockRoot.innerHTML).toContain("49.8/50");
      expect(mockRoot.innerHTML).toContain("新片首发每日排期表");
      expect(mockRoot.innerHTML).toContain("已发旧帖原位换新排期表");
      expect(mockRoot.innerHTML).toContain("MacBook Pro Core i9 · 独立发布工作站");
      expect(mockRoot.innerHTML).toContain("id=\"ac-lf-pools-details\"");
      // Verify 3-Zone zero-interruption cognitive order: 7 Steps -> Active Episodes -> Workstations -> Schedules
      const idx7Steps = mockRoot.innerHTML.indexOf("7 个制作环节实时分布");
      const idxActiveEps = mockRoot.innerHTML.indexOf("正在制作的单集");
      const idxNodes = mockRoot.innerHTML.indexOf("协同工作站实时工位");
      const idxPremSched = mockRoot.innerHTML.indexOf("新片首发每日排期表");
      expect(idx7Steps).toBeGreaterThan(0);
      expect(idxActiveEps).toBeGreaterThan(idx7Steps);
      expect(idxNodes).toBeGreaterThan(idxActiveEps);
      expect(idxPremSched).toBeGreaterThan(idxNodes);

      setUiLocale("en");
      renderAutoCastPage(
        mockRoot,
        { generatedAt: "2026-12-20T11:00:20Z", autoCast: statusJson.autoCast },
        {
          filter: "delivered",
          search: "",
          selectedEpisodeKey: null,
          showPendingQueues: false,
          notice: "",
          viewMode: "factory",
          liveTransport: "cloud_pulse",
          selectedLiveEpisodeKey: "traveling-anthropologist:medical_anthro_s01:03_placebo",
        },
        { onStateChange: () => {}, onTestAlert: async () => {} },
      );
      expect(mockRoot.innerHTML).toContain("Live Cloud Sync · 5s Auto-Refresh");
      expect(mockRoot.innerHTML).toContain("3 · Live Note Swaps");
      expect(mockRoot.innerHTML).toContain("Today 73/100");
      expect(mockRoot.innerHTML).toContain("Render 5/6");
      expect(mockRoot.innerHTML).toContain("Voice 2/2");
      expect(mockRoot.innerHTML).toContain("7 Production Steps Live Status");
      expect(mockRoot.innerHTML).toContain("New Episode Premiere Daily Schedule");
      expect(mockRoot.innerHTML).toContain("In-Place Note Replacement Schedule");
      expect(mockRoot.innerHTML).not.toMatch(/[\u4e00-\u9fff]/);
    } finally {
      setUiLocale("zh-CN");
      resetCachedOplLangForTests();
    }
  });
});
