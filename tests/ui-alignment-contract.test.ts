import { execFileSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it, vi } from "vitest";
import { CAPABILITIES_CONFIG } from "../config/capabilities.config.ts";
import { handleHttpRequest } from "../src/api.ts";
import { sha256Hex, signPayload } from "../src/auth/oidc.ts";
import { buildAutoCastView, ingestRawAutoCastLiveFloorSnapshot } from "../src/routes/autocast.ts";
import { buildSharedSpaceComputeDemoPayload } from "../src/routes/shared-spaces.ts";
import { setKvCache } from "../src/storage.ts";
import { ensureTenantSpace } from "../src/tenant/vault.ts";
import type { HomeInfraStoredSnapshot, HomeInfraView } from "../src/types.ts";
import { renderFleetMonitorPage, renderHomeInfraPage } from "../web/home-infra.ts";
import { buildDateSeries } from "../web/shared/format.ts";
import { resetCachedOplLangForTests, setUiLocale } from "../web/shared/i18n.ts";
import type { AdminAlertsResponse, StatusResponse } from "../web/shared/types.ts";
import { createAlertsController } from "../web/views/alerts-config.ts";
import { renderAutoCastPage } from "../web/views/autocast.ts";
import * as cloudTopologyMod from "../web/views/cloud-topology.ts";
import { renderStatusDashboardView } from "../web/views/status-dashboard.ts";
import { createTestD1 } from "./d1-mock.ts";
import { makeEnv } from "./helpers.ts";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

const VOID_TAGS = new Set([
  "area",
  "base",
  "br",
  "col",
  "embed",
  "hr",
  "img",
  "input",
  "link",
  "meta",
  "param",
  "source",
  "track",
  "wbr",
]);

interface ParsedHtmlElement {
  tag: string;
  classes: string[];
  children: ParsedHtmlElement[];
}

function parseHtmlTree(html: string): ParsedHtmlElement {
  const root: ParsedHtmlElement = { tag: "#root", classes: [], children: [] };
  const stack: ParsedHtmlElement[] = [root];
  const tagRe = /<!--[\s\S]*?-->|<\/([a-zA-Z][a-zA-Z0-9:-]*)\s*>|<([a-zA-Z][a-zA-Z0-9:-]*)((?:\s+[^<>]*?)?)(\/?)>/g;
  let m: RegExpExecArray | null;

  while ((m = tagRe.exec(html)) !== null) {
    if (m[0].startsWith("<!--")) continue;
    const closeTag = m[1]?.toLowerCase();
    if (closeTag) {
      for (let i = stack.length - 1; i >= 1; i--) {
        if (stack[i]!.tag === closeTag) {
          stack.length = i;
          break;
        }
      }
      continue;
    }
    const openTag = m[2]!.toLowerCase();
    const attrs = m[3] ?? "";
    const selfClosing = m[4] === "/" || VOID_TAGS.has(openTag);
    const clsMatch = /\bclass="([^"]*)"/.exec(attrs);
    const classes = clsMatch ? clsMatch[1]!.trim().split(/\s+/).filter(Boolean) : [];
    const node: ParsedHtmlElement = { tag: openTag, classes, children: [] };
    stack[stack.length - 1]!.children.push(node);
    if (!selfClosing) {
      stack.push(node);
    }
  }
  return root;
}

function findElementsByClass(
  node: ParsedHtmlElement,
  className: string,
  out: ParsedHtmlElement[] = [],
): ParsedHtmlElement[] {
  if (node.classes.includes(className)) {
    out.push(node);
  }
  for (const child of node.children) {
    findElementsByClass(child, className, out);
  }
  return out;
}

class MockRootElement {
  innerHTML = "";
  textContent = "";
  hidden = false;
  disabled = false;
  dataset: Record<string, string> = {};
  style: Record<string, string> = {};
  classList = {
    add: () => {},
    remove: () => {},
    toggle: () => {},
    contains: () => false,
  };
  addEventListener(): void {}
  removeEventListener(): void {}
  querySelector(): null {
    return null;
  }
  querySelectorAll(): never[] {
    return [];
  }
  getAttribute(): null {
    return null;
  }
  setAttribute(): void {}
  scrollIntoView(): void {}
  focus(): void {}
}

function buildAuthoritativeV3Snapshot(nowIso: string): Record<string, unknown> {
  return {
    schema: "opl.autocast.dashboard_snapshot.v3",
    schema_version: "3.2.0",
    generated_at: nowIso,
    window_min: 60,
    invariants_ok: true,
    health: {
      state: "operational",
      headline: "V4 状态中枢运行平稳 · 近 60 分钟落盘 18 / 发布回执 24（42 集/小时）",
      headline_en: "V4 State Hub healthy · 18 commits / 24 publish acks in 60m (42 ep/h)",
      subheadline: "守恒恒等 100/120 已对齐 · 待制作 6 · 平台待同步 14 · 隔离 0",
      subheadline_en: "Conserved 100/120 aligned · Vault pending 6 · Live pending 14 · Quarantined 0",
      reasons: [],
    },
    alerts: [],
    conservation_check: {
      total_active: 120,
      aligned_count: 100,
      vault_pending_count: 6,
      live_pending_count: 14,
      quarantined_count: 0,
      blocked_compliance_count: 0,
      sum_partitions: 120,
      zero_duplicate_active_leases: true,
      ok: true,
    },
    queue_depth: {
      vault_pending: 6,
      live_pending: 14,
      active_leases: 2,
      quarantined: 0,
    },
    accounts: {
      "acct-alpha": {
        account_id: "acct-alpha",
        display_name: "科学剧场 Alpha",
        display_name_en: "Science Theatre Alpha",
        total_active: 80,
        aligned_count: 68,
        vault_pending_count: 4,
        live_pending_count: 8,
        quarantined_count: 0,
        blocked_compliance_count: 0,
        conservation_ok: true,
        action_breakdown: {
          none: 68,
          build_audio: 1,
          build_srt: 1,
          build_video: 2,
          swap_video: 4,
          publish_new: 4,
        },
        by_platform: {
          xiaohongshu: {
            total_active: 60,
            aligned_count: 52,
            vault_pending_count: 2,
            live_pending_count: 6,
            publish_new_count: 2,
            swap_count: 4,
            quarantined_count: 0,
            blocked_compliance_count: 0,
          },
          bilibili: {
            total_active: 20,
            aligned_count: 16,
            vault_pending_count: 2,
            live_pending_count: 2,
            publish_new_count: 2,
            swap_count: 0,
            quarantined_count: 0,
            blocked_compliance_count: 0,
          },
        },
      },
      "acct-beta": {
        account_id: "acct-beta",
        display_name: "人文图谱 Beta",
        display_name_en: "Humanities Atlas Beta",
        total_active: 40,
        aligned_count: 32,
        vault_pending_count: 2,
        live_pending_count: 6,
        quarantined_count: 0,
        blocked_compliance_count: 0,
        conservation_ok: true,
        action_breakdown: {
          none: 32,
          build_video: 2,
          publish_new: 6,
        },
        // Intentionally omit by_platform to verify .ac-lf-v3-acct-plats.is-empty subgrid slot parity
      },
    },
    throughput: {
      window_min: 60,
      committed_stages: 18,
      published_acks: 24,
      ep_per_hour: 42.0,
      by_action: {
        build_audio: { committed: 4, failed: 0, published_ack: 0, avg_duration_ms: 12400 },
        build_srt: { committed: 8, failed: 0, published_ack: 0, avg_duration_ms: 1800 },
        build_video: { committed: 6, failed: 0, published_ack: 0, avg_duration_ms: 35200 },
        swap_video: { committed: 0, failed: 0, published_ack: 24, avg_duration_ms: 21500 },
      },
    },
    vault: {
      vault_id: "demo-vault",
      vault_mounted: true,
      total_vault_gib: 128.4,
      total_tib: 32.0,
      free_tib: 18.2,
    },
    nodes: [
      {
        node_id: "WS-M5",
        role: "state-hub+render-worker",
        capabilities: ["state_hub", "render", "tts"],
        status: "online",
        last_seen_at: nowIso,
        slots: {
          render_ok: true,
          render_busy: 2,
          render_total: 4,
          tts_ok: true,
          tts_busy: 1,
          tts_total: 2,
          host_disk_free_gib: 640,
          host_disk_used_pct: 38,
        },
      },
      {
        node_id: "PUB-01",
        role: "publisher",
        capabilities: ["publisher"],
        status: "online",
        last_seen_at: nowIso,
        slots: {
          publish_profiles: 2,
          publish_busy: 1,
          outbox_pending: 0,
          disk_free_gib: 410,
          disk_used_pct: 44,
        },
      },
    ],
    edition_telemetry: {
      schema: "opl.production_edition_telemetry.v1",
      generatedAt: nowIso,
      targetEdition: "2.4",
      targetEditionCode: "Std 2.4",
      headTargetEdition: "2.6",
      headTargetEditionCode: "Std 2.6",
      totalAnimations: 120,
      vaultAtTargetCount: 120,
      vaultBelowTargetCount: 0,
      vaultAtTargetPct: 100,
      vaultAtHeadCount: 112,
      vaultBelowHeadCount: 8,
      vaultAtHeadPct: 93.3,
      vaultByEdition: { "2.6": 112, "2.4": 8 },
      subEngineUpgradePlanCounts: {
        no_op: 100,
        publish_swap_only: 12,
        subtitle_and_film_only: 8,
      },
      subEngines: {
        asset_engine: {
          engineId: "asset_engine",
          labelZh: "剪纸视觉资产引擎",
          labelEn: "Papercut Asset Engine",
          latestSemver: "2.1.0",
          latestSemverLabel: "v2.1.0",
          upgradeCostAction: "stage_and_film_only",
          totalCount: 120,
          readyCount: 120,
          laggingCount: 0,
          readyPct: 100,
          bySemver: { "2.1.0": 120 },
        },
        stage_engine: {
          engineId: "stage_engine",
          labelZh: "舞台动画与运镜引擎",
          labelEn: "2.5D Stage & Camera Engine",
          latestSemver: "2.7.0",
          latestSemverLabel: "v2.7.0",
          upgradeCostAction: "stage_and_film_only",
          totalCount: 120,
          readyCount: 120,
          laggingCount: 0,
          readyPct: 100,
          bySemver: { "2.7.0": 120 },
        },
        voice_engine: {
          engineId: "voice_engine",
          labelZh: "配音与韵律母带引擎",
          labelEn: "Voice & Prosody Engine",
          latestSemver: "2.5.0",
          latestSemverLabel: "v2.5.0",
          upgradeCostAction: "revoice_and_render",
          totalCount: 120,
          readyCount: 120,
          laggingCount: 0,
          readyPct: 100,
          bySemver: { "2.5.0": 120 },
        },
        subtitle_engine: {
          engineId: "subtitle_engine",
          labelZh: "字幕对齐与多语排版引擎",
          labelEn: "Subtitle & Layout Engine",
          latestSemver: "2.6.0",
          latestSemverLabel: "v2.6.0",
          upgradeCostAction: "subtitle_and_film_only",
          totalCount: 120,
          readyCount: 112,
          laggingCount: 8,
          readyPct: 93.3,
          bySemver: { "2.6.0": 112, "2.4.0": 8 },
        },
        qa_engine: {
          engineId: "qa_engine",
          labelZh: "质控与平台合规引擎",
          labelEn: "Motion QA & Compliance Engine",
          latestSemver: "2.5.0",
          latestSemverLabel: "v2.5.0",
          upgradeCostAction: "metadata_or_qa_only",
          totalCount: 120,
          readyCount: 120,
          laggingCount: 0,
          readyPct: 100,
          bySemver: { "2.5.0": 120 },
        },
        package_engine: {
          engineId: "package_engine",
          labelZh: "封面与交付封装引擎",
          labelEn: "Poster & Packaging Engine",
          latestSemver: "2.5.0",
          latestSemverLabel: "v2.5.0",
          upgradeCostAction: "cover_only",
          totalCount: 120,
          readyCount: 120,
          laggingCount: 0,
          readyPct: 100,
          bySemver: { "2.5.0": 120 },
        },
      },
      accounts: {},
    },
    overview: {
      matrix_meta: {
        matrix_id: "demo-matrix",
        registered_engines: ["opl-autocast"],
        workshops: [
          { workshop_id: "WS-01", name: "主力制作车间", name_en: "Primary Workshop", account_ids: ["acct-alpha"], engines: ["opl-autocast"] },
          { workshop_id: "WS-02", name: "协同制作车间", name_en: "Secondary Workshop", account_ids: ["acct-beta"], engines: ["opl-autocast"] },
        ],
        publish_stations: [
          { station_id: "PUB-01", name: "一号发布台", name_en: "Dispatch #1", account_ids: ["acct-alpha"], role: "primary_unified" },
          { station_id: "PUB-02", name: "二号发布台", name_en: "Dispatch #2", account_ids: ["acct-beta"], role: "secondary" },
        ],
      },
      accounts_meta: {
        "acct-alpha": {
          account_id: "acct-alpha",
          display_name: "科学剧场 Alpha",
          display_name_en: "Science Theatre Alpha",
          status: "active",
          workshop_id: "WS-01",
          publish_station_id: "PUB-01",
          primary_platform: "xiaohongshu",
          secondary_platforms: ["bilibili"],
          vault_gib: 86.2,
          metrics: {
            total_views: 150000,
            total_collects: 12000,
            total_likes: 9000,
            total_comments: 300,
            total_shares: 800,
            total_rise_fans: 1200,
            account_inventory_total: 68,
          },
        },
        "acct-beta": {
          account_id: "acct-beta",
          display_name: "人文图谱 Beta",
          display_name_en: "Humanities Atlas Beta",
          status: "active",
          workshop_id: "WS-02",
          publish_station_id: "PUB-02",
          primary_platform: "xiaohongshu",
          secondary_platforms: [],
          vault_gib: 42.2,
        },
      },
      series: [
        {
          account_id: "acct-alpha",
          series_id: "sr-cosmos",
          display_name: "宇宙尺度专题",
          topic_domain_id: "physics",
          topic_domain_label: "物理与宇宙",
          topic_domain_label_en: "Physics & Cosmos",
          planned_count: 2,
          sealed_count: 2,
          live_verified_count: 2,
          live_outdated_count: 0,
          staged_pending_count: 0,
          local_only_count: 0,
          views: 150000,
          collects: 12000,
          likes: 9000,
          rise_fans: 1200,
          episodes: [
            { id: "01", n: 1, t: "光年尺度 Ep01", st: "live_verified", nid: "n1001", qa: 49, dur: 64.2 },
            { id: "02", n: 2, t: "事件视界 Ep02", st: "live_verified", nid: "n1002", qa: 48.5, dur: 61.0 },
          ],
        },
        {
          account_id: "acct-beta",
          series_id: "sr-quantum",
          display_name: "量子测量与因果律深度图解专题",
          topic_domain_id: "quantum",
          topic_domain_label: "量子科学",
          topic_domain_label_en: "Quantum Science",
          planned_count: 2,
          sealed_count: 2,
          live_verified_count: 1,
          live_outdated_count: 0,
          staged_pending_count: 1,
          local_only_count: 0,
          episodes: [
            { id: "01", n: 1, t: "波函数坍缩", st: "live_verified", nid: "n2001", qa: 49 },
            { id: "02", n: 2, t: "贝尔不等式", st: "staged_pending_publish", act: "publish_new", qa: 48 },
          ],
        },
      ],
      top_episodes: [
        {
          account_id: "acct-alpha",
          series_display_name: "宇宙尺度专题",
          title: "光年尺度 Ep01",
          views: 150000,
          collects: 12000,
          likes: 9000,
          rise_fans: 1200,
          avg_view_time_sec: 44.2,
        },
      ],
      metrics_refreshed_at: nowIso,
    },
  };
}

describe("Internalized UI Alignment & Swiss-Grid Subgrid Contract", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    setUiLocale("zh-CN");
    resetCachedOplLangForTests();
  });

  it("passes static CSS & template alignment contract (scripts/ui-alignment-check.mjs) with 0 violations", () => {
    const out = execFileSync(process.execPath, [path.join(ROOT, "scripts", "ui-alignment-check.mjs")], {
      encoding: "utf8",
    });
    const report = JSON.parse(out) as {
      ok: boolean;
      violations: number;
      subgridCardCount: number;
      subgridCards: Array<{ file: string; selector: string; span: number }>;
    };
    expect(report.ok).toBe(true);
    expect(report.violations).toBe(0);
    expect(report.subgridCardCount).toBeGreaterThanOrEqual(16);
  });

  it("enforces exact direct-child slot count === grid-row span N across every rendered subgrid card on all routes and locales", async () => {
    const out = execFileSync(process.execPath, [path.join(ROOT, "scripts", "ui-alignment-check.mjs")], {
      encoding: "utf8",
    });
    const { subgridCards } = JSON.parse(out) as {
      subgridCards: Array<{ file: string; selector: string; span: number }>;
    };

    const expectedSpans = new Map<string, number>();
    for (const item of subgridCards) {
      const classMatch = /^\.([a-zA-Z0-9_-]+)$/.exec(item.selector);
      if (classMatch) {
        expectedSpans.set(classMatch[1]!, item.span);
      }
    }
    expect(expectedSpans.size).toBeGreaterThanOrEqual(16);

    const db = createTestD1();
    const env = makeEnv(db, {
      ADMIN_ACCESS_TOKEN: "example-admin-passcode-16chars-ok",
      ADMIN_TOKEN_EMAIL: "ops@example.com",
      TENANT_VAULT_KEY: "test-ui-contract-vault-key-32chr!",
    });
    const nowMs = Date.now();
    const nowIso = new Date(nowMs).toISOString();

    await setKvCache(
      env.DB,
      "billing:tencent:v1",
      {
        month: "2026-12",
        balanceCny: 1620.5,
        monthSpendCny: 198.2,
        monthlyBudgetCny: 2500,
        fixedMonthlyCny: 196,
        source: "live_bill_delta",
        updatedAt: nowIso,
      },
      3600,
      nowMs,
    );
    await setKvCache(
      env.DB,
      "billing:gcp:v1",
      {
        month: "2026-12",
        estimatedMonthUsd: 12.4,
        monthlyGrantUsd: 300,
        netOutOfPocketUsd: 0,
        grantValidUntil: "2027-06-30",
        spotVmCount: 2,
        backupTotalBytes: 12_400_000_000,
        updatedAt: nowIso,
      },
      3600,
      nowMs,
    );

    const sid = "test-ui-contract-sid";
    const sessionHash = await sha256Hex(sid);
    const expSec = Math.floor(nowMs / 1000) + 3600;
    await env.DB.prepare(
      `INSERT INTO sessions (session_hash, sub, email, name, role, notification_email, notification_email_verified, oidc_access_token, created_at, expires_at)
       VALUES (?1, ?2, ?3, ?4, ?5, ?6, 1, null, ?7, ?8)`,
    )
      .bind(
        sessionHash,
        "user-admin",
        "ops@example.com",
        "Ops Admin",
        CAPABILITIES_CONFIG.auth.adminRoleValue,
        "ops@example.com",
        nowIso,
        new Date(expSec * 1000).toISOString(),
      )
      .run();

    const signedAdmin = await signPayload(
      env.SESSION_SECRET,
      JSON.stringify({
        v: 1,
        sid,
        sub: "user-admin",
        email: "ops@example.com",
        name: "Ops Admin",
        role: CAPABILITIES_CONFIG.auth.adminRoleValue,
        notificationEmail: "ops@example.com",
        notificationEmailVerified: true,
        exp: expSec,
        d1Persisted: true,
      }),
    );
    const adminResp = await handleHttpRequest(
      new Request(`${env.APP_ORIGIN}/api/status?days=30`, {
        headers: { Cookie: `opl_status_sid=${encodeURIComponent(signedAdmin)}` },
      }),
      env,
    );
    const rawAdminData = (await adminResp.json()) as StatusResponse;
    const adminData: StatusResponse = {
      ...rawAdminData,
      authenticated: true,
      billing: rawAdminData.billing ?? {
        tencent: {
          apiConfigured: true,
          month: "2026-12",
          balanceCny: 1620.5,
          monthSpendCny: 198.2,
          monthlyBudgetCny: 2500,
          fixedMonthlyCny: 196,
          idleMonthlyCny: 0,
          sourceMode: "live_api",
          snapshotNote: "",
          productBreakdown: [],
          trafficPackages: [],
          updatedAt: nowIso,
        },
        gcp: {
          updatedAt: nowIso,
          sourceMode: "live_api",
          apiConfigured: true,
          billingAccountId: "012345-ABCDEF",
          monthlyGrantUsd: 300,
          grantValidUntil: "2027-06-30",
          budgetAmountUsd: 300,
          estimatedMonthUsd: 12.4,
          netOutOfPocketUsd: 0,
          spotVmCount: 2,
          spotVmSpec: "e2-standard-4",
          backupTotalBytes: 12_400_000_000,
          backupObjectCount: 14,
          breakdown: [],
          snapshotNote: "",
        },
        baselineItems: [],
      },
    };

    const tenantSpace = await ensureTenantSpace(
      env,
      { tenantSub: "user-admin", tenantEmail: "ops@example.com" },
      nowIso,
    );
    await ingestRawAutoCastLiveFloorSnapshot(
      env,
      buildAuthoritativeV3Snapshot(nowIso),
      nowMs,
      { tenantSub: "user-admin", tenantEmail: "ops@example.com", space: tenantSpace },
      { skipAlertDispatch: true },
    );
    const sampleAutoCast = await buildAutoCastView(env, nowMs + 5_000, {
      sub: "user-admin",
      email: "ops@example.com",
    });
    expect(sampleAutoCast).toBeDefined();

    const demoComputeSnap = buildSharedSpaceComputeDemoPayload("Demo Compute Pool", "demo-compute", nowIso);
    const computeSnapWithEdgeCases: HomeInfraStoredSnapshot = {
      ...demoComputeSnap,
      receivedAt: nowIso,
      derivedState: "operational",
      localNodes: [
        ...(demoComputeSnap.localNodes ?? []),
        {
          id: "svc-minimal-proxy",
          name: "Minimal Edge Relay",
          category: "service",
          ip: "192.0.2.99",
          ok: true,
          state: "operational",
          summary: "Zero-metric service card edge case",
        },
      ],
    };

    const fleetSnap: HomeInfraStoredSnapshot = {
      receivedAt: nowIso,
      derivedState: "operational",
      collectorHost: "hub-node-01",
      collectedAt: nowIso,
      sites: [],
      localNodes: [],
      backups: [],
      pveHosts: [
        {
          id: "host-apple",
          nodeId: "ws-apple-01",
          hostName: "ws-apple-01",
          displayName: "Apple Workstation",
          roleLabel: "Primary Hub",
          chipModel: "Apple M-Series",
          osLabel: "macOS",
          ip: "192.0.2.10",
          sshCommand: "ssh ws-apple-01",
          remoteUrl: "https://desk.example.test/apple",
          powerState: "online",
          ok: true,
          state: "operational",
          cpuCoresTotal: 14,
          cpuUtilPct1m: 32,
          load1: 3.1,
          load5: 2.8,
          load15: 2.4,
          memTotalMib: 65536,
          memAvailMib: 32768,
          diskTotalGib: 2048,
          diskFreeGib: 1200,
          diskUsedPct: 41.4,
          gpus: [{ index: 0, name: "Apple Unified GPU", vendor: "apple", utilPct: 40, vramUsedMib: 24576, vramTotalMib: 65536 }],
        },
        {
          id: "host-cuda-sleep",
          nodeId: "ws-cuda-02",
          hostName: "ws-cuda-02",
          displayName: "CUDA Workstation",
          roleLabel: "Batch Render",
          chipModel: "x86_64",
          osLabel: "Ubuntu LTS",
          ip: "192.0.2.21",
          powerState: "sleeping",
          wakeCapable: true,
          sleepingSince: "2026-12-31T10:00:00Z",
          ok: true,
          state: "operational",
          cpuCoresTotal: 24,
          load1: 0,
          load5: 0,
          load15: 0,
          memTotalMib: 65536,
          memAvailMib: 65536,
          diskTotalGib: 2048,
          diskFreeGib: 1500,
          diskUsedPct: 26.8,
          gpus: [{ index: 0, name: "Discrete GPU 24GB", vendor: "nvidia", utilPct: 0, vramUsedMib: 0, vramTotalMib: 24576 }],
        },
      ],
    };

    const sampleAlertsPayload: AdminAlertsResponse = {
      settings: {
        enabled: true,
        minTier: "p1",
        notifyOnDegraded: true,
        notifyOnRecovery: true,
        cooldownMinutes: 30,
        email: { enabled: true, fromName: "Status Bot", fromAddress: "alerts@example.com", recipients: ["ops@example.com"] },
        oplLinkPush: {
          enabled: true,
          boundAccounts: [{ email: "ops@example.com", deviceCount: 1, lastSyncedAt: nowIso }],
          targets: [
            {
              id: "ios-1",
              name: "Ops Phone",
              tokenPreview: "a1b2c3d4…",
              publicKeyPreview: "x25519_pk…",
              sandbox: false,
              enabled: true,
              source: "opl_cloud",
              accountEmail: "ops@example.com",
            },
          ],
        },
        webhook: { enabled: false, hasUrl: false, urlPreview: "" },
      },
      channels: {
        email: { ready: true, provider: "resend", detail: "Ready" },
        oplLinkPush: { apnsConfigured: true, targetCount: 1, enabledTargetCount: 1, ready: true, detail: "1 device paired" },
        webhook: { ready: false, detail: "Optional" },
      },
      deliveries: [],
      suggestedEmail: { email: "ops@example.com", verified: true, source: "oidc" },
    };

    const exercisedCounts = new Map<string, number>();
    const mismatches: string[] = [];

    const verifyRenderedHtml = (surfaceName: string, html: string) => {
      const tree = parseHtmlTree(html);
      for (const [cls, expectedSpan] of expectedSpans.entries()) {
        const cards = findElementsByClass(tree, cls);
        for (const card of cards) {
          exercisedCounts.set(cls, (exercisedCounts.get(cls) ?? 0) + 1);
          if (card.children.length !== expectedSpan) {
            const childDesc = card.children.map((c) => `${c.tag}.${c.classes.join(".")}`).join(", ");
            mismatches.push(
              `[${surfaceName}] .${cls} expected ${expectedSpan} direct children (grid-row: span ${expectedSpan}), got ${card.children.length}: [${childDesc}]`,
            );
          }
        }
      }
    };

    for (const locale of ["zh-CN", "en"] as const) {
      vi.stubGlobal("document", {
        title: "",
        cookie: `opl_lang=${locale}`,
        documentElement: { lang: locale, dataset: { lang: locale } },
        getElementById: () => null,
      });
      vi.stubGlobal("window", {
        location: {
          hostname: "status.example.test",
          pathname: "/",
          search: "",
          protocol: "https:",
          href: "https://status.example.test/",
        },
        localStorage: { getItem: () => null, setItem: () => {}, removeItem: () => {} },
        addEventListener: () => {},
        removeEventListener: () => {},
        dispatchEvent: () => true,
        clearInterval: () => {},
        setInterval: () => 1,
      });
      vi.stubGlobal("CSS", { escape: (s: string) => s });
      setUiLocale(locale);

      // 1. `/` Status & FinOps Dashboard
      const dashRoot = new MockRootElement() as unknown as HTMLElement;
      renderStatusDashboardView(dashRoot, adminData, {
        currentDays: 30,
        expandedPanels: new Set(),
        cloudTopoState: { zoom: "fit", selectedNodeId: null, collapsed: false, inspectorOpen: false, fullscreen: false },
        cloudTopologyMod,
        dashboardNotice: "",
        onDaysChange: () => {},
        onNoticeChange: () => {},
        onRerender: () => {},
        onReloadStatus: async () => {},
      });
      verifyRenderedHtml(`status(${locale})`, dashRoot.innerHTML);

      // 2. `/alerts` Notification Center
      vi.stubGlobal("fetch", async () => new Response(JSON.stringify(sampleAlertsPayload), { status: 200 }));
      const alertsRoot = new MockRootElement() as unknown as HTMLElement;
      const alertsCtrl = createAlertsController({
        appRoot: alertsRoot,
        getCurrentData: () => adminData,
        getCurrentView: () => "alerts",
        renderAuthControls: () => {},
        navigateToView: () => {},
      });
      await alertsCtrl.load();
      verifyRenderedHtml(`alerts(${locale})`, alertsRoot.innerHTML);

      // 3. `/spaces/:slug` Shared Compute Cluster
      const spaceRoot = new MockRootElement() as unknown as HTMLElement;
      const spaceView: HomeInfraView = {
        ownerEmail: "ops@example.com",
        overallState: "operational",
        staleMinutes: 0.5,
        staleThresholdMinutes: 15,
        isStale: false,
        sharedSpace: {
          slug: "demo-compute",
          name: "Demo Compute Pool",
          description: "",
          visibilityMode: "internal_members",
          viewerDomains: [],
          hideIpForViewers: false,
          myRole: "admin",
          canManage: true,
          canDelete: true,
          createdByEmail: "ops@example.com",
        },
        snapshot: computeSnapWithEdgeCases,
        history: [],
        deadman: { status: "ok", staleSince: null, lastAlertAt: null, lastRecoveryAt: null, recentEvents: [] },
      };
      renderHomeInfraPage(
        spaceRoot,
        { generatedAt: nowIso, homeInfra: spaceView },
        {
          activeTab: "home",
          tabOrder: [],
          tabReorderMode: false,
          layoutMode: "vertical",
          expandedGroups: new Set(),
          selectedNodeId: null,
          inspectorOpen: false,
          fullscreen: false,
          zoom: "fit",
          domainFilter: "all",
          computeFoldOpen: true,
          showFriendDevices: false,
          showTenantAccess: true,
          newTokenPlaintext: null,
          notice: "",
        },
        buildDateSeries,
        { onStateChange: () => {}, onTestAlert: async () => {} },
      );
      verifyRenderedHtml(`shared-space(${locale})`, spaceRoot.innerHTML);

      // 4. `/fleet` Real-Time Host Monitor
      const fleetRoot = new MockRootElement() as unknown as HTMLElement;
      renderFleetMonitorPage(
        fleetRoot,
        {
          generatedAt: nowIso,
          homeInfra: {
            ownerEmail: "ops@example.com",
            overallState: "operational",
            staleMinutes: 0.4,
            staleThresholdMinutes: 15,
            isStale: false,
            snapshot: fleetSnap,
            history: [],
            deadman: { status: "ok", staleSince: null, lastAlertAt: null, lastRecoveryAt: null, recentEvents: [] },
          },
        },
        {
          activeTab: "home",
          tabOrder: [],
          tabReorderMode: false,
          layoutMode: "auto",
          expandedGroups: new Set(),
          selectedNodeId: null,
          inspectorOpen: false,
          fullscreen: false,
          zoom: "fit",
          domainFilter: "all",
          showFriendDevices: false,
          notice: "",
        },
        { onStateChange: () => {}, onTestAlert: async () => {} },
      );
      verifyRenderedHtml(`fleet(${locale})`, fleetRoot.innerHTML);

      // 5. `/autocast` Matrix Overview (default + active episode search hitting matchHintHtml)
      for (const searchQuery of ["", "ep01"]) {
        const acOverviewRoot = new MockRootElement() as unknown as HTMLElement;
        renderAutoCastPage(
          acOverviewRoot,
          { generatedAt: nowIso, autoCast: sampleAutoCast! },
          {
            filter: "all",
            search: searchQuery,
            selectedEpisodeKey: null,
            showPendingQueues: false,
            notice: "",
            viewMode: "overview",
          },
          { onStateChange: () => {}, onTestAlert: async () => {} },
        );
        verifyRenderedHtml(`autocast-overview(${locale},q=${searchQuery || "none"})`, acOverviewRoot.innerHTML);
      }

      // 6. `/autocast?view=factory` Live Floor (all deck cards expanded)
      const acFactoryRoot = new MockRootElement() as unknown as HTMLElement;
      renderAutoCastPage(
        acFactoryRoot,
        { generatedAt: nowIso, autoCast: sampleAutoCast! },
        {
          filter: "delivered",
          search: "",
          selectedEpisodeKey: null,
          showPendingQueues: false,
          notice: "",
          viewMode: "factory",
          liveTransport: "cloud_pulse",
          factoryCollapsedCards: [],
        },
        { onStateChange: () => {}, onTestAlert: async () => {} },
      );
      verifyRenderedHtml(`autocast-factory(${locale})`, acFactoryRoot.innerHTML);
    }

    expect(mismatches).toEqual([]);

    const unexercised = [...expectedSpans.keys()].filter((cls) => (exercisedCounts.get(cls) ?? 0) === 0);
    expect(unexercised).toEqual([]);
  });
});
