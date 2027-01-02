import { describe, expect, it, vi } from "vitest";
import {
  defaultAlertSettings,
  listAlertDeliveries,
  saveAlertSettings,
} from "../src/alerts/dispatcher.ts";
import {
  decodeBase64Flexible,
  encodeBase64UrlNoPad,
  openOplLinkPush,
  x25519BasePoint,
} from "../src/alerts/hpke.ts";
import {
  AUTOCAST_FENCE_LAG_DEADMAN_MINUTES,
  buildAutoCastView,
  clearAutoCastNavSummary,
  evaluateAutoCastDeadman,
  ingestRawAutoCastLiveFloorSnapshot,
  normalizeV3SnapshotToLiveFloor,
  persistAutoCastProductionSnapshot,
  persistAutoCastPublishSnapshot,
  readAutoCastNavSummary,
} from "../src/routes/autocast.ts";
import { ensureTenantSpace, getTenantVaultEntry, setTenantVaultEntry } from "../src/tenant/vault.ts";
import type { AutoCastDeadmanState, AutoCastView } from "../src/types.ts";
import { setUiLocale } from "../web/shared/i18n.ts";
import { renderAutoCastPage } from "../web/views/autocast.ts";
import { buildAutoCastLiveFloorHtml } from "../web/views/autocast-live-floor.ts";
import { createTestD1 } from "./d1-mock.ts";
import { makeEnv } from "./helpers.ts";

function buildSampleV3Snapshot(): Record<string, unknown> {
  return {
    schema: "opl.autocast.dashboard_snapshot.v3",
    schema_version: "3.1.0",
    generated_at: "2026-12-22T07:00:00Z",
    window_min: 60,
    invariants_ok: true,
    conservation_check: {
      total_active: 100,
      aligned_count: 60,
      vault_pending_count: 15,
      live_pending_count: 25,
      quarantined_count: 0,
      blocked_compliance_count: 0,
      sum_partitions: 100,
      zero_duplicate_active_leases: true,
      ok: true,
    },
    queue_depth: {
      vault_pending: 15,
      live_pending: 25,
      active_leases: 2,
      quarantined: 0,
    },
    accounts: {
      "acct-alpha": {
        account_id: "acct-alpha",
        total_active: 68,
        aligned_count: 40,
        vault_pending_count: 10,
        live_pending_count: 18,
        quarantined_count: 0,
        blocked_compliance_count: 0,
        conservation_ok: true,
        action_breakdown: {
          none: 40,
          build_audio: 3,
          build_srt: 5,
          build_video: 2,
          swap_video: 12,
          swap_cover: 6,
        },
      },
      "acct-pro": {
        account_id: "acct-pro",
        total_active: 32,
        aligned_count: 20,
        vault_pending_count: 5,
        live_pending_count: 7,
        quarantined_count: 0,
        blocked_compliance_count: 0,
        conservation_ok: true,
        action_breakdown: {
          none: 20,
          build_video: 5,
          publish_new: 7,
        },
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
        swap_cover: { committed: 0, failed: 0, published_ack: 8, avg_duration_ms: 4100 },
        swap_video: { committed: 0, failed: 0, published_ack: 16, avg_duration_ms: 21500 },
      },
    },
    quarantined_top: [],
    nodes: [
      {
        node_id: "NODE-HUB",
        role: "state-hub,reconciler",
        capabilities: ["state_hub", "reconciler", "mps_render"],
        status: "online",
        last_seen_at: "2026-12-22T06:59:55Z",
      },
      {
        node_id: "NODE-PUB",
        role: "publisher",
        capabilities: ["publisher", "outbox_ack"],
        status: "online",
        last_seen_at: "2026-12-22T06:59:58Z",
      },
    ],
    warmup_status: {
      "acct-pro": {
        total_reserve: 32,
        vault_sealed_ready: 32,
        ready_for_d3_unlock: true,
        target_unlock_date: "2026-12-23",
      },
    },
  };
}

describe("AutoCast V3 Dashboard Snapshot Single-Hop Normalization & Rendering", () => {
  it("normalizes raw opl.autocast.dashboard_snapshot.v3 payloads while preserving v3Snapshot invariants", () => {
    const raw = buildSampleV3Snapshot();
    const norm = normalizeV3SnapshotToLiveFloor(raw, "2026-12-22T07:00:05Z");
    expect(norm).not.toBeNull();
    expect(norm?.schema).toBe("opl.autocast.dashboard_snapshot.v3");
    expect(norm?.collectorHost).toBe("OPL-V4-STATE-HUB");
    expect(norm?.guardian.online).toBe(true);
    expect(norm?.workloads.remake.total).toBe(100);
    expect(norm?.workloads.remake.remaining).toBe(15);
    expect(norm?.workloads.inPlaceUpdate.readyOnVault).toBe(18);
    expect(norm?.workloads.newPublish.totalQueued).toBe(7);
    expect(norm?.stages.find((s) => s.id === "publish")?.completedToday).toBe(24);
    expect(norm?.nodes.length).toBe(2);
    expect(norm?.v3Snapshot?.conservation_check.sum_partitions).toBe(100);
    expect(norm?.v3Snapshot?.invariants_ok).toBe(true);
  });

  it("prefers backend view_model action_totals and runner_state over client-side re-derivation", async () => {
    const raw = buildSampleV3Snapshot();
    raw.view_model = {
      version: 1,
      overall_state: "degraded",
      runner_state: "stalled",
      action_totals: {
        build_audio: 1,
        build_srt: 2,
        build_video: 3,
        build_cover: 4,
        publish_new: 11,
        swap_video: 5,
        swap_cover: 2,
        swap_copy: 1,
        swap_carousel: 0,
        republish_deleted: 0,
        swap_total: 8,
        vault_pending_total: 10,
        live_pending_total: 19,
      },
      conservation: {
        total_active: 100,
        aligned: 71,
        vault_pending: 10,
        live_pending: 19,
        quarantined: 0,
        blocked_compliance: 0,
        ok: true,
      },
    };
    const norm = normalizeV3SnapshotToLiveFloor(raw, "2026-12-22T07:00:05Z");
    expect(norm).not.toBeNull();
    expect(norm?.workloads.newPublish.totalQueued).toBe(11);
    expect(norm?.workloads.inPlaceUpdate.readyOnVault).toBe(8);
    expect(norm?.guardian.online).toBe(true);

    const db = createTestD1();
    const env = makeEnv(db, { TENANT_VAULT_KEY: "test-vm-vault-key-32-bytes-long!!" });
    const nowMs = Date.parse("2026-12-22T07:00:05Z");
    const space = await ensureTenantSpace(env, { tenantSub: "77", tenantEmail: "vm@example.org" }, "2026-12-22T07:00:00Z");
    await ingestRawAutoCastLiveFloorSnapshot(env, raw, nowMs, { tenantSub: "77", tenantEmail: "vm@example.org", space });
    const view = await buildAutoCastView(env, nowMs, { sub: "77", email: "vm@example.org" });
    expect(view?.overallState).toBe("degraded");
    expect(view?.funnel.stagedPendingPublishEpisodes).toBe(11);
    expect(view?.funnel.liveOutdatedEpisodes).toBe(8);
  });

  it("renders V3 conservation, throughput, quarantine, and D3 reserve chips in both zh-CN and en without CJK leaks", () => {
    const norm = normalizeV3SnapshotToLiveFloor(buildSampleV3Snapshot(), "2026-12-22T07:00:05Z")!;
    const acView: AutoCastView = {
      ownerEmail: "owner@example.com",
      overallState: "operational",
      headline: "OK",
      subheadline: "OK",
      staleRunningMinutes: 20,
      prodSyncMinutes: 1,
      pubSyncMinutes: 1,
      production: null,
      publish: null,
      liveFloor: {
        ...norm,
        receivedAt: "2026-12-22T07:00:05Z",
      },
      liveFloorSyncSeconds: 5,
      funnel: {
        totalSeries: 10,
        graduatedSeriesCount: 10,
        plannedEpisodes: 100,
        sealedEpisodes: 85,
        papercutSealedEpisodes: 85,
        papercutLiveEpisodes: 60,
        stagedPendingPublishEpisodes: 7,
        liveTotalEpisodes: 78,
        liveAlignedEpisodes: 60,
        liveOutdatedEpisodes: 18,
        localOnlyEpisodes: 0,
        planningSeriesCount: 0,
        planningEpisodesCount: 0,
      },
      reconciledSeries: [],
      upgradeCandidates: [],
      history: [],
      deadman: { status: "ok", reason: null, alertSince: null, lastAlertAt: null, lastRecoveryAt: null, recentEvents: [] },
    };

    const state = {
      filter: "all" as const,
      search: "",
      selectedEpisodeKey: null,
      showPendingQueues: false,
      notice: "",
      viewMode: "factory" as const,
      selectedAccountId: "",
      liveCategoryFilter: null,
      liveStageFilter: null,
      liveNodeFilter: null,
      selectedLiveEpisodeKey: null,
      showAllFinishedLiveEpisodes: false,
      livePoolsExpanded: false,
      liveScheduleAccountFilter: null,
      expandedScheduleDayKey: null,
      liveAlertsEnabled: false,
      liveTransport: "cloud_pulse" as const,
    };

    setUiLocale("zh-CN");
    const htmlZh = buildAutoCastLiveFloorHtml(acView, state);
    expect(htmlZh).toContain("ac-lf-v3-conservation-card");
    expect(htmlZh).toContain("守恒恒等 · 60 对齐 + 15 待制作 + 25 待同步 + 0 隔离 = 100");
    expect(htmlZh).not.toContain("库待算");
    expect(htmlZh).toContain("吞吐 42 集/小时（近 60m 完成 18 · 回执 24）");
    expect(htmlZh).toContain("首发储备 32/32（已解锁）");
    expect(htmlZh).toContain("全链路 8 个生产环节实时分布");
    expect(htmlZh).toContain("第一阶段 · 前期内容与素材筹备");
    expect(htmlZh).toContain("第二阶段 · 动画音画生产与平台交付");
    expect(htmlZh).toContain("选题调研与证据");
    expect(htmlZh).toContain("脚本与分镜编写");
    expect(htmlZh).toContain("视觉与剪纸素材");
    expect(htmlZh).toContain("已就绪 ✓");
    expect(htmlZh).not.toContain("7 个制作环节");

    setUiLocale("en");
    const htmlEn = buildAutoCastLiveFloorHtml(acView, state);
    expect(htmlEn).toContain("ac-lf-v3-conservation-card");
    expect(htmlEn).toContain("Conserved · 60 aligned + 15 build + 25 live + 0 quarantined = 100");
    expect(htmlEn).toContain("Throughput 42 ep/h (60m commits 18 · acks 24)");
    expect(htmlEn).toContain("Launch Reserve 32/32 (open)");
    expect(htmlEn).toContain("8-Stage End-to-End Pipeline Live Status");
    expect(htmlEn).toContain("Phase 1 · Pre-Production &amp; Assets");
    expect(htmlEn).toContain("Phase 2 · Animation Production &amp; Delivery");
    expect(htmlEn).not.toMatch(/[\u4e00-\u9fff]/);
    setUiLocale("zh-CN");
  });

  it("renders asset_ready count, premiere_buckets, and cooldown_frozen unlock state accurately", () => {
    const raw = buildSampleV3Snapshot() as any;
    raw.conservation_check.asset_ready_count = 267;
    raw.queue_depth.asset_ready = 267;
    raw.premiere_buckets = { total: 281, auto_scheduled: 175, cooldown_frozen: 37, awaiting_owner: 65, held: 4 };
    raw.warmup_status = {
      "acct-pro": {
        total_reserve: 32,
        vault_sealed_ready: 32,
        ready_for_d3_unlock: true,
        target_unlock_date: "2026-12-23",
        daily_cap: 5,
        unlock_state: "unlocked",
      },
      "acct-cool": {
        total_reserve: 200,
        vault_sealed_ready: 200,
        ready_for_d3_unlock: true,
        target_unlock_date: "2026-12-26",
        cooldown_publish_until: "2027-01-01T23:59:59+08:00",
        effective_unlock_date: "2027-01-02",
        unlock_state: "cooldown_frozen",
      },
    };
    raw.accounts["acct-alpha"].asset_ready_count = 10;
    const norm = normalizeV3SnapshotToLiveFloor(raw, "2026-12-29T01:30:00Z")!;
    const acView = {
      generatedAt: "2026-12-29T01:30:00Z",
      liveFloor: norm,
    } as any;
    const state = {
      filter: "all",
      search: "",
      selectedEpisodeKey: null,
      showPendingQueues: false,
      notice: null,
      liveSearch: "",
      liveStatusFilter: "all",
      liveAccountFilter: null,
      liveScheduleTab: "in_place",
      liveScheduleAccountFilter: null,
      expandedScheduleDayKey: null,
      liveAlertsEnabled: false,
      liveTransport: "cloud_pulse" as const,
    } as any;
    setUiLocale("zh-CN");
    const htmlZh = buildAutoCastLiveFloorHtml(acView, state);
    expect(htmlZh).toContain("内部拼接底片 267 已封存");
    expect(htmlZh).toContain("已解锁 · 5/日");
    expect(htmlZh).toContain("冷静期至 01-01");
    expect(htmlZh).toContain("底片已封存 10");
    expect(htmlZh).toContain("未放行 65");
    expect(htmlZh).not.toContain("待拍板");
  });

  it("renders all 3 accounts in Card 4 without slice(0,3) truncation and moves premiere_buckets to progress legend", () => {
    const raw = buildSampleV3Snapshot() as any;
    raw.accounts = {
      "acct-alpha": {
        ...raw.accounts["acct-alpha"],
        account_id: "acct-alpha",
        action_breakdown: { publish_new: 89 },
        premiere_buckets: { total: 89, auto_scheduled: 0, cooldown_frozen: 71, awaiting_owner: 18, held: 0 },
      },
      "acct-beta": {
        ...raw.accounts["acct-alpha"],
        account_id: "acct-beta",
        action_breakdown: { publish_new: 152 },
        premiere_buckets: { total: 152, auto_scheduled: 152, cooldown_frozen: 0, awaiting_owner: 0, held: 0 },
      },
      "acct-gamma": {
        ...raw.accounts["acct-alpha"],
        account_id: "acct-gamma",
        action_breakdown: { publish_new: 20 },
        premiere_buckets: { total: 20, auto_scheduled: 20, cooldown_frozen: 0, awaiting_owner: 0, held: 0 },
      },
    };
    raw.overview = {
      accounts_meta: {
        "acct-alpha": { display_name: "Alpha Med", display_name_en: "Alpha Med" },
        "acct-beta": { display_name: "Beta Lab", display_name_en: "Beta Lab" },
        "acct-gamma": { display_name: "Gamma Pro", display_name_en: "Gamma Pro" },
      },
    };
    raw.premiere_buckets = { total: 261, auto_scheduled: 172, cooldown_frozen: 71, awaiting_owner: 18, held: 0 };
    raw.warmup_status = {
      "acct-alpha": {
        total_reserve: 89,
        vault_sealed_ready: 89,
        ready_for_d3_unlock: true,
        target_unlock_date: "2026-12-26",
        cooldown_publish_until: "2027-01-01T23:59:59+08:00",
        effective_unlock_date: "2027-01-02",
        unlock_state: "cooldown_frozen",
      },
      "acct-gamma": {
        total_reserve: 20,
        vault_sealed_ready: 20,
        ready_for_d3_unlock: true,
        target_unlock_date: "2026-12-23",
        daily_cap: 5,
        unlock_state: "unlocked",
      },
    };
    const norm = normalizeV3SnapshotToLiveFloor(raw, "2026-12-29T03:00:00Z")!;
    const acView = { generatedAt: "2026-12-29T03:00:00Z", liveFloor: norm } as any;
    const state = {
      filter: "all",
      search: "",
      selectedEpisodeKey: null,
      showPendingQueues: false,
      notice: null,
      liveSearch: "",
      liveStatusFilter: "all",
      liveAccountFilter: null,
      liveScheduleTab: "in_place",
      liveScheduleAccountFilter: null,
      expandedScheduleDayKey: null,
      liveAlertsEnabled: false,
      liveTransport: "cloud_pulse" as const,
    } as any;

    setUiLocale("zh-CN");
    const htmlZh = buildAutoCastLiveFloorHtml(acView, state);
    const card4MatchZh = htmlZh.match(/<article[^>]*is-newpub[\s\S]*?<\/article>/);
    expect(card4MatchZh).toBeTruthy();
    const card4Zh = card4MatchZh![0];
    expect(card4Zh).toContain("Alpha Med");
    expect(card4Zh).toContain("Beta Lab");
    expect(card4Zh).toContain("Gamma Pro");
    expect(card4Zh).toContain("ac-progress-legend");
    const legendZh = card4Zh.match(/<div class="ac-progress-legend[\s\S]*?<\/div>/)?.[0] || "";
    expect(legendZh).toContain("自动 172");
    expect(legendZh).toContain("冷静 71");
    expect(legendZh).toContain("未放行 18");
    expect(legendZh).not.toContain("暂扣 0");
    expect(card4Zh).not.toContain("暂扣 0");
    expect(card4Zh).not.toContain("待拍板");
    expect(card4Zh).toContain("publish_approved=0");
    expect(card4Zh).toContain("01-02 解禁");
    expect(card4Zh).toContain("含 18 未放行");

    setUiLocale("en");
    const htmlEn = buildAutoCastLiveFloorHtml(acView, state);
    const card4MatchEn = htmlEn.match(/<article[^>]*is-newpub[\s\S]*?<\/article>/);
    expect(card4MatchEn).toBeTruthy();
    const card4En = card4MatchEn![0];
    expect(card4En).toContain("Alpha Med");
    expect(card4En).toContain("Beta Lab");
    expect(card4En).toContain("Gamma Pro");
    expect(card4En).toContain("172 auto");
    expect(card4En).toContain("71 cooldown");
    expect(card4En).toContain("18 unapproved");
    expect(card4En).not.toMatch(/[\u4e00-\u9fff]/);
    setUiLocale("zh-CN");
  });

  it("purges legacy prod/pub zombie keys on V3 ingest, auto-recovers stale job_stalled deadman, and discovers pure-V3 nav summary", async () => {
    const db = createTestD1();
    const env = makeEnv(db, {
      TENANT_VAULT_KEY: "test-v3-cutover-vault-key-32-bytes!!",
    });
    const baseMs = Date.parse("2026-12-22T09:00:00Z");
    const staleMs = baseMs - 115 * 60_000;
    const staleIso = new Date(staleMs).toISOString();
    const nowIso = new Date(baseMs).toISOString();
    const space = await ensureTenantSpace(
      env,
      { tenantSub: "42", tenantEmail: "ops@example.org" },
      staleIso,
    );
    const target = { tenantSub: "42", tenantEmail: "ops@example.org", space };

    await persistAutoCastProductionSnapshot(
      env,
      {
        collectorHost: "legacy-prod",
        collectedAt: staleIso,
        summary: {
          totalSeries: 1,
          totalPlannedEpisodes: 10,
          totalSealedEpisodes: 10,
          papercutSeries: 1,
          papercutEpisodes: 10,
          t1VividEpisodes: 0,
          collageEpisodes: 0,
          catalogCheckOk: true,
          qualityDebtCount: 0,
        },
        series: [],
      },
      staleMs,
      target,
    );
    await persistAutoCastPublishSnapshot(
      env,
      {
        collectorHost: "legacy-pub",
        collectedAt: staleIso,
        account: { accountId: "default", name: "Demo", uid: "u-demo", inventoryTotal: 10 },
        runner: { state: "running", batchLabel: "old-batch", lastActivityAt: staleIso, logTail: [] },
        gates: {
          screenLocked: true,
          caffeinateActive: true,
          opencliDaemonActive: true,
          batchLockHeld: true,
          queuePaused: false,
          diskFreeGib: 120,
          diskUsedPct: 40,
          load1: 0.8,
        },
        queues: {
          pendingFirstPublishCount: 0,
          pendingFirstPublishAuthorized: false,
          pendingUpdatesCount: 0,
          pendingFirstPublishItems: [],
          pendingUpdatesItems: [],
        },
        ledgerSummary: {
          totalLiveRows: 10,
          verifiedRows: 10,
          papercutLiveRows: 10,
          collageLiveRows: 0,
          dupNotes: 0,
          dupEpisodes: 0,
          unresolvedTasks: 0,
          failedTasksRecent: 0,
        },
        ledgerEntries: [],
      },
      staleMs,
      { target, skipAlertDispatch: true },
    );
    await setTenantVaultEntry(
      env,
      "42",
      "autocast:deadman",
      {
        status: "alerting",
        reason: "job_stalled",
        alertSince: staleIso,
        lastAlertAt: staleIso,
        lastRecoveryAt: null,
        recentEvents: [],
      } satisfies AutoCastDeadmanState,
      86_400,
      staleMs,
    );

    // Before V3 ingest: legacy running snapshot is 115m stale -> outage without screen-lock blame.
    const beforeView = await buildAutoCastView(env, baseMs, { sub: "42", email: "ops@example.org" });
    expect(beforeView?.overallState).toBe("outage");
    expect(beforeView?.subheadline).not.toContain("屏幕处于锁定状态");

    // Ingest authoritative healthy V3 snapshot via shared mirror/HTTP entrypoint.
    const rawV3 = {
      ...buildSampleV3Snapshot(),
      generated_at: nowIso,
      health: {
        state: "operational",
        headline: "V4 状态中枢运行平稳 · 近 60 分钟落盘 18 / 发布回执 24（42 集/小时）",
        headline_en: "V4 State Hub healthy · 18 commits / 24 publish acks in 60m (42 ep/h)",
        subheadline: "守恒恒等 60/100 已对齐 · 待制作 15 · 平台待同步 25 · 隔离 0",
        subheadline_en: "Conserved 60/100 aligned · Vault pending 15 · Live pending 25 · Quarantined 0",
        reasons: [],
      },
      alerts: [],
      activity: {
        last_committed_at: nowIso,
        last_published_ack_at: nowIso,
        publisher_online: true,
        publisher_last_seen_at: nowIso,
        publisher_node_count: 1,
      },
    };
    const ingestRes = await ingestRawAutoCastLiveFloorSnapshot(env, rawV3, baseMs, target, {
      skipAlertDispatch: true,
    });
    expect(ingestRes.ok).toBe(true);

    // Legacy zombie keys must be physically purged.
    expect(await getTenantVaultEntry(env, "42", "autocast:prod", nowIso)).toBeNull();
    expect(await getTenantVaultEntry(env, "42", "autocast:pub", nowIso)).toBeNull();

    // Deadman must auto-recover to ok.
    const deadmanAfter = await getTenantVaultEntry<AutoCastDeadmanState>(env, "42", "autocast:deadman", nowIso);
    expect(deadmanAfter?.status).toBe("ok");
    expect(deadmanAfter?.reason).toBeNull();

    // Pure V3 projection returns operational without legacy prod/pub.
    const afterView = await buildAutoCastView(env, baseMs + 5_000, { sub: "42", email: "ops@example.org" });
    expect(afterView?.overallState).toBe("operational");
    expect(afterView?.production).toBeNull();
    expect(afterView?.publish).toBeNull();
    expect(afterView?.prodSyncMinutes).toBeNull();
    expect(afterView?.pubSyncMinutes).toBeNull();
    expect(afterView?.liveFloorSyncSeconds).toBe(5);
    expect(afterView?.headline).not.toContain("停滞");
    expect(afterView?.subheadline).not.toContain("锁定");

    // Nav summary remains discoverable from pure-V3 row even after clearing cached summary.
    await clearAutoCastNavSummary(env, "42");
    const nav = await readAutoCastNavSummary(env, baseMs + 5_000, { sub: "42", email: "ops@example.org" }, { onlyIfActive: true });
    expect(nav).toBeDefined();
    expect(nav?.overallState).toBe("operational");
    expect(nav?.accountCount).toBe(2);
    expect(nav?.sealedEpisodes).toBe(85);
  });

  it("evaluates V3 deadman solely on telemetry disconnect and authoritative V3 outage", async () => {
    const db = createTestD1();
    const env = makeEnv(db, {
      TENANT_VAULT_KEY: "test-v3-deadman-vault-key-32-bytes!!",
    });
    const t0 = Date.parse("2026-12-22T09:00:00Z");
    const t0Iso = new Date(t0).toISOString();
    const space = await ensureTenantSpace(
      env,
      { tenantSub: "55", tenantEmail: "dm@example.org" },
      t0Iso,
    );
    const target = { tenantSub: "55", tenantEmail: "dm@example.org", space };

    await ingestRawAutoCastLiveFloorSnapshot(
      env,
      {
        ...buildSampleV3Snapshot(),
        generated_at: t0Iso,
        health: {
          state: "operational",
          headline: "V3 healthy",
          headline_en: "V3 healthy",
          subheadline: "All good",
          subheadline_en: "All good",
          reasons: [],
        },
        alerts: [],
      },
      t0,
      target,
      { skipAlertDispatch: true },
    );

    // 1) Fresh healthy V3 -> no alert.
    await evaluateAutoCastDeadman(env, new Date(t0 + 2 * 60_000).toISOString());
    let dm = await getTenantVaultEntry<AutoCastDeadmanState>(env, "55", "autocast:deadman", t0Iso);
    expect(dm?.status ?? "ok").toBe("ok");

    // 2) Stale telemetry (30m > default 20m) -> telemetry_disconnected.
    await evaluateAutoCastDeadman(env, new Date(t0 + 30 * 60_000).toISOString());
    dm = await getTenantVaultEntry<AutoCastDeadmanState>(env, "55", "autocast:deadman", new Date(t0 + 30 * 60_000).toISOString());
    expect(dm?.status).toBe("alerting");
    expect(dm?.reason).toBe("telemetry_disconnected");

    // 3) Outage reported directly by V3 hub -> v3_health_outage (recovered first on healthy pulse).
    const t1 = t0 + 35 * 60_000;
    const t1Iso = new Date(t1).toISOString();
    await ingestRawAutoCastLiveFloorSnapshot(
      env,
      {
        ...buildSampleV3Snapshot(),
        generated_at: t1Iso,
        health: {
          state: "operational",
          headline: "ok",
          headline_en: "ok",
          subheadline: "ok",
          subheadline_en: "ok",
          reasons: [],
        },
        alerts: [],
      },
      t1,
      target,
      { skipAlertDispatch: true },
    );
    const t2 = t1 + 60_000;
    const t2Iso = new Date(t2).toISOString();
    await ingestRawAutoCastLiveFloorSnapshot(
      env,
      {
        ...buildSampleV3Snapshot(),
        generated_at: t2Iso,
        health: {
          state: "outage",
          headline: "隔离区存在 1 集异常剧集待复核",
          headline_en: "1 episode quarantined for review",
          subheadline: "其余队列继续推进",
          subheadline_en: "Remaining queues keep running",
          reasons: ["quarantined_episodes"],
        },
        alerts: [
          {
            code: "quarantined_episodes",
            level: "critical",
            title: "隔离区存在 1 集异常剧集待复核",
            title_en: "1 episode quarantined for review",
            detail: "其余队列继续推进",
            detail_en: "Remaining queues keep running",
          },
        ],
      },
      t2,
      target,
      { skipAlertDispatch: true },
    );
    await evaluateAutoCastDeadman(env, new Date(t2 + 30_000).toISOString());
    dm = await getTenantVaultEntry<AutoCastDeadmanState>(env, "55", "autocast:deadman", new Date(t2 + 30_000).toISOString());
    expect(dm?.status).toBe("alerting");
    expect(dm?.reason).toBe("v3_health_outage");
  });

  it("renders pure-V3 overview & factory pages cleanly in zh-CN and en with V3 sync badge and zero CJK leaks", () => {
    const raw = {
      ...buildSampleV3Snapshot(),
      health: {
        state: "operational",
        headline: "V4 状态中枢运行平稳 · 近 60 分钟落盘 18 / 发布回执 24（42 集/小时）",
        headline_en: "V4 State Hub healthy · 18 commits / 24 publish acks in 60m (42 ep/h)",
        subheadline: "守恒恒等 60/100 已对齐 · 待制作 15 · 平台待同步 25 · 隔离 0",
        subheadline_en: "Conserved 60/100 aligned · Vault pending 15 · Live pending 25 · Quarantined 0",
        reasons: [],
      },
      alerts: [],
    };
    const norm = normalizeV3SnapshotToLiveFloor(raw, "2026-12-22T07:00:05Z")!;
    const acView: AutoCastView = {
      ownerEmail: "owner@example.com",
      overallState: "operational",
      headline: "V4 状态中枢运行平稳 · 近 60 分钟落盘 18 / 发布回执 24（42 集/小时）",
      headlineEn: "V4 State Hub healthy · 18 commits / 24 publish acks in 60m (42 ep/h)",
      subheadline: "守恒恒等 60/100 已对齐 · 待制作 15 · 平台待同步 25 · 隔离 0",
      subheadlineEn: "Conserved 60/100 aligned · Vault pending 15 · Live pending 25 · Quarantined 0",
      staleRunningMinutes: 20,
      prodSyncMinutes: null,
      pubSyncMinutes: null,
      liveFloorSyncSeconds: 12,
      production: null,
      publish: null,
      liveFloor: { ...norm, receivedAt: "2026-12-22T07:00:05Z" },
      funnel: {
        totalSeries: 10,
        graduatedSeriesCount: 0,
        plannedEpisodes: 100,
        sealedEpisodes: 85,
        papercutSealedEpisodes: 85,
        papercutLiveEpisodes: 78,
        stagedPendingPublishEpisodes: 7,
        liveTotalEpisodes: 78,
        liveAlignedEpisodes: 60,
        liveOutdatedEpisodes: 18,
        localOnlyEpisodes: 15,
        planningSeriesCount: 0,
        planningEpisodesCount: 0,
      },
      reconciledSeries: [],
      upgradeCandidates: [],
      history: [],
      deadman: { status: "ok", reason: null, alertSince: null, lastAlertAt: null, lastRecoveryAt: null, recentEvents: [] },
    };

    const root = {
      innerHTML: "",
      querySelector: () => null,
      querySelectorAll: () => [],
    } as unknown as HTMLElement;

    setUiLocale("zh-CN");
    renderAutoCastPage(
      root,
      { generatedAt: "2026-12-22T07:00:17Z", autoCast: acView },
      { filter: "delivered", search: "", selectedEpisodeKey: null, showPendingQueues: false, notice: "", viewMode: "overview" },
      { onStateChange: () => {}, onTestAlert: async () => {} },
    );
    expect(root.innerHTML).toContain("V4 状态中枢：12s 前");
    expect(root.innerHTML).not.toContain("发布工位：");
    expect(root.innerHTML).not.toContain("生产车间：");
    expect(root.innerHTML).toContain("V4 守恒恒等 · 60/100 已对齐");
    expect(root.innerHTML).not.toContain("ac-alert-card");

    renderAutoCastPage(
      root,
      { generatedAt: "2026-12-22T07:00:17Z", autoCast: acView },
      { filter: "delivered", search: "", selectedEpisodeKey: null, showPendingQueues: false, notice: "", viewMode: "factory" },
      { onStateChange: () => {}, onTestAlert: async () => {} },
    );
    expect(root.innerHTML).toContain("V4 状态中枢在线");
    expect(root.innerHTML).not.toContain("自动续跑守护 · 1");

    setUiLocale("en");
    renderAutoCastPage(
      root,
      { generatedAt: "2026-12-22T07:00:17Z", autoCast: acView },
      { filter: "delivered", search: "", selectedEpisodeKey: null, showPendingQueues: false, notice: "", viewMode: "overview" },
      { onStateChange: () => {}, onTestAlert: async () => {} },
    );
    expect(root.innerHTML).toContain("V4 State Hub: 12s ago");
    expect(root.innerHTML).not.toMatch(/[\u4e00-\u9fff]/);
    renderAutoCastPage(
      root,
      { generatedAt: "2026-12-22T07:00:17Z", autoCast: acView },
      { filter: "delivered", search: "", selectedEpisodeKey: null, showPendingQueues: false, notice: "", viewMode: "factory" },
      { onStateChange: () => {}, onTestAlert: async () => {} },
    );
    expect(root.innerHTML).toContain("V4 State Hub Online");
    expect(root.innerHTML).not.toMatch(/[\u4e00-\u9fff]/);
    setUiLocale("zh-CN");
  });

  it("projects full V3.2 observability (node vitals/slots, active tasks, recent events, bottlenecks, schedules, overview series & traffic) in zh-CN and en", async () => {
    const db = createTestD1();
    const env = makeEnv(db, {
      TENANT_VAULT_KEY: "test-v32-full-obs-vault-key-32-bytes!",
    });
    const nowMs = Date.parse("2026-12-22T09:30:00Z");
    const nowIso = new Date(nowMs).toISOString();
    const space = await ensureTenantSpace(
      env,
      { tenantSub: "88", tenantEmail: "obs@example.org" },
      nowIso,
    );
    const target = { tenantSub: "88", tenantEmail: "obs@example.org", space };

    const rawV32 = {
      ...buildSampleV3Snapshot(),
      generated_at: nowIso,
      health: {
        state: "operational",
        headline: "V4 状态中枢运行平稳 · 近 60 分钟落盘 18 / 发布回执 24（42 集/小时）",
        headline_en: "V4 State Hub healthy · 18 commits / 24 publish acks in 60m (42 ep/h)",
        subheadline: "守恒恒等 60/100 已对齐 · 待制作 15 · 平台待同步 25 · 隔离 0",
        subheadline_en: "Conserved 60/100 aligned · Vault pending 15 · Live pending 25 · Quarantined 0",
        reasons: [],
      },
      alerts: [],
      activity: {
        last_committed_at: nowIso,
        last_published_ack_at: nowIso,
        publisher_online: true,
        publisher_last_seen_at: nowIso,
        publisher_node_count: 1,
      },
      vault: {
        vault_id: "demo-vault",
        vault_mounted: true,
        total_vault_gib: 34.5,
        total_tib: 54.5,
        free_tib: 34.7,
      },
      nodes: [
        {
          node_id: "WS-M5",
          role: "state-hub+render-worker",
          capabilities: ["render", "tts"],
          status: "online",
          gpu_temp_c: 52,
          mem_used_gib: 34.0,
          slots: {
            render_ok: true,
            render_busy: 2,
            render_total: 3,
            tts_ok: true,
            tts_busy: 1,
            tts_total: 1,
            cpu_load1: 4.5,
            mem_total_gib: 64.0,
            gpu_util_pct: 68,
            vram_used_mib: 12288,
            vram_total_mib: 24576,
            host_disk_free_gib: 240.0,
            host_disk_used_pct: 48.0,
            render_encoder: "h264_videotoolbox",
            render_jobs_completed: 839,
          },
          last_seen_at: nowIso,
        },
        {
          node_id: "PUB-03",
          role: "publisher+render-worker",
          capabilities: ["publisher"],
          status: "online",
          slots: {
            outbox_pending: 0,
            publish_profiles: 3,
            disk_free_gib: 180.0,
            disk_used_pct: 36.0,
            active_tasks: [
              {
                account_id: "acct-alpha",
                slot_label: "acct-alpha",
                episode_title: "Sample Live Swap Episode",
                action_label: "edit_running",
                started_at: nowIso,
                busy: true,
              },
            ],
          },
          last_seen_at: nowIso,
        },
      ],
      recent_events: [
        {
          event_id: 101,
          episode_key: "acct-alpha:ser-a:01",
          account_id: "acct-alpha",
          series_id: "ser-a",
          series_display_name: "Series Alpha",
          title: "Episode Alpha 01",
          action_kind: "swap_video",
          event_type: "published_ack",
          worker_node: "PUB-03",
          duration_ms: 18500,
          qa_score: 48.6,
          note_id: "note1234567890",
          created_at: nowIso,
        },
      ],
      bottlenecks: [
        {
          code: "slow_build_srt",
          stage: "build_srt",
          level: "warn",
          title: "build_srt avg latency high (42.5s/item)",
          title_en: "build_srt avg latency high (42.5s/item)",
          detail: "Inspect alignment stage",
          detail_en: "Inspect alignment stage",
          metric_value: 42.5,
        },
      ],
      schedules: {
        in_place: [
          {
            wave_id: "acct-alpha-in-place",
            account_id: "acct-alpha",
            account_label: "Alpha",
            wave_title: "In-place swap (video 12 · cover 6)",
            wave_title_en: "In-place swap (video 12 · cover 6)",
            total: 58,
            completed: 40,
            ready_on_vault: 18,
            remaining: 18,
            status: "running",
            eta_label: "~0.8h at 24/h",
            eta_label_en: "~0.8h at 24/h",
          },
        ],
        premiere: [
          {
            day_key: "acct-pro:2026-12-23",
            iso_date: "2026-12-23",
            day_offset: 1,
            account_id: "acct-pro",
            account_label: "Pro",
            episode_count: 2,
            cumulative_after: 2,
            account_total_queued: 7,
            series_summary: "Series Pro",
            first_episode_title: "Ep 01",
            last_episode_title: "Ep 02",
          },
        ],
      },
      overview: {
        matrix_meta: {
          matrix_id: "demo-matrix",
          registered_engines: ["opl-autocast"],
          dashboard_contract: { panel_title: "Content Matrix", panel_title_en: "Content Matrix" },
          workshops: [{ workshop_id: "WS-01", name: "Workshop 01", name_en: "Workshop 01", engines: ["opl-autocast"] }],
          publish_stations: [{ station_id: "PUB-03", name: "Station 03", name_en: "Station 03", role: "primary_unified" }],
        },
        accounts_meta: {
          "acct-alpha": {
            account_id: "acct-alpha",
            display_name: "Alpha Channel",
            display_name_en: "Alpha Channel",
            status: "active",
            workshop_id: "WS-01",
            publish_station_id: "PUB-03",
            primary_platform: "xiaohongshu",
            secondary_platforms: [],
            vault_gib: 24.5,
            attributes: [
              { key: "persona_voice", label: "Persona", labelEn: "Persona", value: "Host A", valueEn: "Host A" },
              { key: "content_focus", label: "Focus", labelEn: "Focus", value: "Science", valueEn: "Science" },
              { key: "target_audience", label: "Audience", labelEn: "Audience", value: "General", valueEn: "General" },
              { key: "animation_spec", label: "Spec", labelEn: "Spec", value: "2.5D", valueEn: "2.5D" },
            ],
            metrics: {
              total_views: 150000,
              total_collects: 12000,
              total_likes: 9000,
              total_comments: 300,
              total_shares: 800,
              total_rise_fans: 1200,
              account_inventory_total: 58,
            },
          },
          "acct-pro": {
            account_id: "acct-pro",
            display_name: "Pro Channel",
            display_name_en: "Pro Channel",
            status: "active",
            workshop_id: "WS-01",
            publish_station_id: "PUB-03",
            primary_platform: "xiaohongshu",
            secondary_platforms: [],
            vault_gib: 10.0,
          },
        },
        series: [
          {
            account_id: "acct-alpha",
            series_id: "ser-a",
            display_name: "Series Alpha",
            style_id: "papercut_theatre",
            engine_id: "opl-autocast",
            media_kind: "video",
            topic_domain_id: "science_demo",
            topic_domain_label: "Science Demo",
            topic_domain_label_en: "Science Demo",
            planned_count: 1,
            sealed_count: 1,
            live_verified_count: 1,
            live_outdated_count: 0,
            staged_pending_count: 0,
            local_only_count: 0,
            views: 150000,
            collects: 12000,
            likes: 9000,
            rise_fans: 1200,
            episodes: [{ id: "01", n: 1, t: "Episode Alpha 01", st: "live_verified", nid: "note1234", qa: 48.6, dur: 62.5, sha: "abcdef123456" }],
          },
        ],
        top_episodes: [
          {
            account_id: "acct-alpha",
            series_display_name: "Series Alpha",
            title: "Episode Alpha 01",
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

    await ingestRawAutoCastLiveFloorSnapshot(env, rawV32, nowMs, target, { skipAlertDispatch: true });
    const view = await buildAutoCastView(env, nowMs + 10_000, { sub: "88", email: "obs@example.org" });
    expect(view).toBeDefined();
    expect(view?.reconciledSeries.length).toBe(1);
    expect(view?.matrix?.topicDomains.length).toBe(1);
    expect(view?.matrix?.vault?.freeTib).toBe(34.7);
    expect(view?.topEpisodes?.length).toBe(1);
    expect(view?.v3Lanes?.workshop?.busyRenderSlots).toBe(2);
    expect(view?.v3Lanes?.publisher?.activeTasksCount).toBe(1);
    expect(view?.liveFloor?.inPlaceSchedule?.length).toBe(1);
    expect(view?.liveFloor?.premiereSchedule?.length).toBe(1);
    expect(view?.liveFloor?.activeEpisodes.length).toBe(2);

    const root = {
      innerHTML: "",
      querySelector: () => null,
      querySelectorAll: () => [],
    } as unknown as HTMLElement;

    setUiLocale("zh-CN");
    renderAutoCastPage(
      root,
      { generatedAt: new Date(nowMs + 10_000).toISOString(), autoCast: view! },
      { filter: "delivered", search: "", selectedEpisodeKey: null, showPendingQueues: false, notice: "", viewMode: "factory" },
      { onStateChange: () => {}, onTestAlert: async () => {} },
    );
    expect(root.innerHTML).toContain("GPU 68%");
    expect(root.innerHTML).toContain("CPU 4.5");
    expect(root.innerHTML).toContain("字幕时间轴对齐");
    expect(root.innerHTML).not.toContain("build_srt avg latency high");
    expect(root.innerHTML).toContain("is-perf");
    expect(root.innerHTML).toContain("性能提示");
    expect(root.innerHTML).not.toContain("ac-lf-alert-badge is-perf");
    expect(root.innerHTML).toContain("Alpha Channel");
    expect(root.innerHTML).toContain("Pro Channel");
    expect(root.innerHTML).toContain("Sample Live Swap Episode");
    expect(root.innerHTML).toContain("Episode Alpha 01");
    expect(root.innerHTML).toContain("2026-12-23");
    expect(root.innerHTML).toContain("--lf-stage-cols:3");
    expect(root.innerHTML).toContain("--lf-stage-cols:5");

    renderAutoCastPage(
      root,
      { generatedAt: new Date(nowMs + 10_000).toISOString(), autoCast: view! },
      { filter: "delivered", search: "", selectedEpisodeKey: null, showPendingQueues: false, notice: "", viewMode: "overview" },
      { onStateChange: () => {}, onTestAlert: async () => {} },
    );
    expect(root.innerHTML).toContain("Series Alpha");
    expect(root.innerHTML).toContain("Science Demo");
    expect(root.innerHTML).toContain("34.7 / 54.5 TiB");
    expect(root.innerHTML).toContain("15.0万");

    setUiLocale("en");
    renderAutoCastPage(
      root,
      { generatedAt: new Date(nowMs + 10_000).toISOString(), autoCast: view! },
      { filter: "delivered", search: "", selectedEpisodeKey: null, showPendingQueues: false, notice: "", viewMode: "factory" },
      { onStateChange: () => {}, onTestAlert: async () => {} },
    );
    expect(root.innerHTML).toContain("Subtitle Alignment");
    expect(root.innerHTML).not.toContain("PERF HINT");
    expect((view?.liveFloor?.alerts ?? []).some((a) => a.level === "perf")).toBe(false);
    expect(root.innerHTML).not.toMatch(/[\u4e00-\u9fff]/);
    setUiLocale("zh-CN");
  });

  it("separates active slots vs queued backlog, slow perf hints vs errors, merges duplicate PUB-03 nodes, and renders pending queue drilldown", async () => {
    const db = createTestD1();
    const env = makeEnv(db, {
      TENANT_VAULT_KEY: "test-v33-factory-clarity-vault-key!",
    });
    const nowMs = Date.parse("2026-12-22T11:45:00Z");
    const nowIso = new Date(nowMs).toISOString();
    const space = await ensureTenantSpace(
      env,
      { tenantSub: "99", tenantEmail: "clarity@example.org" },
      nowIso,
    );
    const target = { tenantSub: "99", tenantEmail: "clarity@example.org", space };

    const rawSnap = {
      ...buildSampleV3Snapshot(),
      generated_at: nowIso,
      accounts: {
        "acct-alpha": {
          account_id: "acct-alpha",
          display_name: "Alpha Studio",
          display_name_en: "Alpha Studio EN",
          total_active: 20,
          aligned_count: 5,
          vault_pending_count: 0,
          live_pending_count: 15,
          quarantined_count: 0,
          blocked_compliance_count: 0,
          conservation_ok: true,
          action_breakdown: { swap_video: 10, swap_cover: 3, publish_new: 1, republish_deleted: 1 },
        },
        "acct-beta": {
          account_id: "acct-beta",
          display_name: "Beta Lab",
          display_name_en: "Beta Lab EN",
          total_active: 5,
          aligned_count: 0,
          vault_pending_count: 0,
          live_pending_count: 5,
          quarantined_count: 0,
          blocked_compliance_count: 0,
          conservation_ok: true,
          warmup_daily_cap: 0,
          action_breakdown: { publish_new: 5 },
        },
      },
      conservation_check: {
        total_active: 25,
        aligned_count: 5,
        vault_pending_count: 0,
        live_pending_count: 20,
        quarantined_count: 0,
        blocked_compliance_count: 0,
        sum_partitions: 25,
        zero_duplicate_active_leases: true,
        ok: true,
      },
      queue_depth: { vault_pending: 0, live_pending: 20, active_leases: 0, quarantined: 0 },
      nodes: [
        {
          node_id: "PUB-03",
          role: "publisher",
          capabilities: ["publisher"],
          status: "online",
          last_seen_at: nowIso,
          slots: {
            publish_busy: 1,
            publish_profiles: 3,
            active_tasks: [
              {
                account_id: "acct-alpha",
                dispatch_state: "editing_live_parallel:demo_ser/02_sample_clip",
                action_kind: "swap_video",
                series_id: "demo_ser",
                episode_title: "02_sample_clip",
                started_at: nowIso,
                busy: true,
              },
            ],
            accounts_runtime: {
              "acct-alpha": { dispatch_state: "editing_live_parallel:demo_ser/02_sample_clip", live_edits_verified_in_session: 12, logged_in_verified: true },
              "acct-beta": { dispatch_state: "warmup_silent_seed_until_2026-12-23", live_edits_verified_in_session: 0, logged_in_verified: true },
            },
          },
        },
        {
          node_id: "PUB-03",
          role: "render-worker",
          capabilities: ["render"],
          status: "online",
          last_seen_at: nowIso,
          slots: { render_ok: true, render_busy: 0, render_total: 2, render_jobs_completed: 47, render_encoder: "h264_videotoolbox" },
        },
      ],
      bottlenecks: [
        {
          code: "slow_build_video",
          stage: "build_video",
          level: "warn",
          title: "build_video avg latency high (109.6s/item)",
          title_en: "build_video avg latency high (109.6s/item)",
          detail: "Throughput reference only",
          detail_en: "Throughput reference only",
          metric_value: 109.6,
        },
        {
          code: "fail_build_audio",
          stage: "build_audio",
          level: "warn",
          title: "build_audio had 2 failure(s)",
          title_en: "build_audio had 2 failure(s)",
          detail: "Inspect retry queue",
          detail_en: "Inspect retry queue",
          metric_value: 2,
        },
      ],
      schedules: {
        premiere: [
          {
            day_key: "acct-beta:2026-12-23",
            iso_date: "2026-12-23",
            day_offset: 1,
            account_id: "acct-beta",
            account_label: "Beta Lab",
            account_label_en: "Beta Lab EN",
            episode_count: 5,
            cumulative_after: 5,
            account_total_queued: 5,
            series_summary: "Beta Series",
            series_breakdown: ["Beta Series × 5"],
            first_episode_title: "Beta Ep 1",
            last_episode_title: "Beta Ep 5",
          },
        ],
      },
      overview: {
        accounts_meta: {
          "acct-alpha": { account_id: "acct-alpha", display_name: "Alpha Studio", display_name_en: "Alpha Studio EN" },
          "acct-beta": { account_id: "acct-beta", display_name: "Beta Lab", display_name_en: "Beta Lab EN" },
        },
        series: [
          {
            account_id: "acct-alpha",
            series_id: "demo_ser",
            display_name: "Demo Series Title",
            planned_count: 2,
            sealed_count: 2,
            live_verified_count: 0,
            live_outdated_count: 2,
            staged_pending_count: 0,
            local_only_count: 0,
            episodes: [
              { id: "01", n: 1, t: "Swap Video Ep", st: "live_outdated", act: "swap_video", nid: "n12345678" },
              { id: "02", n: 2, t: "Swap Cover Ep", st: "live_outdated", act: "swap_cover", nid: "n87654321" },
            ],
          },
        ],
      },
    };

    await ingestRawAutoCastLiveFloorSnapshot(env, rawSnap, nowMs, target, { skipAlertDispatch: true });
    const view = await buildAutoCastView(env, nowMs + 5_000, { sub: "99", email: "clarity@example.org" });
    expect(view?.liveFloor?.nodes.length).toBe(1);
    expect(view?.liveFloor?.nodes[0]?.accountsRuntime?.length).toBe(2);
    expect(view?.liveFloor?.nodes[0]?.activeTaskSummary).toContain("47");

    const pubStage = view?.liveFloor?.stages.find((s) => s.id === "publish");
    expect(pubStage?.activeCount).toBe(1);
    expect(pubStage?.queuedCount).toBe(20);

    const videoStage = view?.liveFloor?.stages.find((s) => s.id === "video");
    expect(videoStage?.activeCount).toBe(0);
    // Idle stage with no queued/active work suppresses stale slow_* performance badges
    expect(videoStage?.bottleneckKind).toBeNull();
    expect(videoStage?.bottleneckLabel).toBeNull();

    const audioStage = view?.liveFloor?.stages.find((s) => s.id === "audio");
    expect(audioStage?.bottleneckKind).toBe("error");
    expect(audioStage?.bottleneckLabel).toBe("有报错");

    const root = { innerHTML: "", querySelector: () => null, querySelectorAll: () => [] } as unknown as HTMLElement;
    setUiLocale("zh-CN");
    renderAutoCastPage(
      root,
      { generatedAt: nowIso, autoCast: view! },
      { filter: "delivered", search: "", selectedEpisodeKey: null, showPendingQueues: false, notice: "", viewMode: "factory", expandedPendingSeriesKey: "acct-alpha::demo_ser" },
      { onStateChange: () => {}, onTestAlert: async () => {} },
    );
    expect(root.innerHTML).not.toContain("20 集运行中");
    expect(root.innerHTML).toContain("待处理 20 集");
    expect(root.innerHTML).toContain("实时同步中");
    expect(root.innerHTML).not.toContain(">耗时偏高<");
    expect(root.innerHTML).not.toContain(">满载<");
    expect(root.innerHTML).not.toContain("is-perf");
    expect(root.innerHTML).toContain("is-error");
    expect(root.innerHTML).toContain("异常报错");
    expect(root.innerHTML).not.toContain("build_video");
    expect(root.innerHTML).not.toContain("editing_live_parallel");
    expect(root.innerHTML).toContain("Alpha Studio");
    expect(root.innerHTML).toContain("Beta Lab (5)");
    expect(root.innerHTML).toContain("Demo Series Title");
    expect(root.innerHTML).toContain("Swap Video Ep");
    expect(root.innerHTML).toContain("Swap Cover Ep");
    expect(root.innerHTML).toContain("养号至 12-23");

    // When video stage HAS pending work + avg_rtf is reported, show RTF silently and slow badge only on stage/conservation chip (never in top alerts)
    const baseTp = buildSampleV3Snapshot().throughput as Record<string, unknown>;
    const baseByAction = (baseTp?.by_action ?? {}) as Record<string, unknown>;
    const activeSlowSnap = {
      ...rawSnap,
      accounts: {
        ...rawSnap.accounts,
        "acct-alpha": {
          ...rawSnap.accounts["acct-alpha"],
          total_active: 23,
          vault_pending_count: 3,
          action_breakdown: { ...rawSnap.accounts["acct-alpha"].action_breakdown, build_video: 3 },
        },
      },
      conservation_check: {
        ...rawSnap.conservation_check,
        total_active: 28,
        vault_pending_count: 3,
        sum_partitions: 28,
      },
      throughput: {
        ...baseTp,
        by_action: {
          ...baseByAction,
          build_video: { committed: 4, failed: 0, published_ack: 0, avg_duration_ms: 175800, avg_media_duration_ms: 206800, avg_rtf: 0.85, sampled_count: 4 },
        },
      },
    };
    await ingestRawAutoCastLiveFloorSnapshot(env, activeSlowSnap, nowMs + 10_000, target, { skipAlertDispatch: true });
    const slowView = await buildAutoCastView(env, nowMs + 15_000, { sub: "99", email: "clarity@example.org" });
    expect((slowView?.liveFloor?.alerts ?? []).some((a) => a.level === "perf")).toBe(false);
    const activeVideoStage = slowView?.liveFloor?.stages.find((s) => s.id === "video");
    expect(activeVideoStage?.bottleneckKind).toBe("slow");
    expect(activeVideoStage?.bottleneckLabel).toBe("耗时偏高");
    expect(activeVideoStage?.detail).toContain("0.85×实时");
    expect(activeVideoStage?.detailEn).toContain("0.85x RT");
    setUiLocale("zh-CN");
    renderAutoCastPage(
      root,
      { generatedAt: new Date(nowMs + 15_000).toISOString(), autoCast: slowView! },
      { filter: "delivered", search: "", selectedEpisodeKey: null, showPendingQueues: false, notice: "", viewMode: "factory" },
      { onStateChange: () => {}, onTestAlert: async () => {} },
    );
    expect(root.innerHTML).toContain(">耗时偏高<");
    expect(root.innerHTML).toContain("0.85×实时");
    expect(root.innerHTML).toContain("is-perf");
    expect(root.innerHTML).not.toContain("ac-lf-alert-badge is-perf");
    setUiLocale("zh-CN");
  });

  it("renders two-phase 8-stage preprod metrics, registered tasks, compliance errors on step 2, and clean English parity", async () => {
    const db = createTestD1();
    const env = makeEnv(db, {
      TENANT_VAULT_KEY: "test-v34-preprod-registry-vault-key!",
    });
    const nowMs = Date.parse("2026-12-22T12:00:00Z");
    const nowIso = new Date(nowMs).toISOString();
    const space = await ensureTenantSpace(
      env,
      { tenantSub: "101", tenantEmail: "preprod@example.org" },
      nowIso,
    );
    const target = { tenantSub: "101", tenantEmail: "preprod@example.org", space };

    const rawSnap = {
      ...buildSampleV3Snapshot(),
      generated_at: nowIso,
      window_min: 60,
      invariants_ok: true,
      conservation_check: {
        total_active: 50,
        aligned_count: 40,
        vault_pending_count: 5,
        live_pending_count: 3,
        blocked_compliance_count: 2,
        quarantined_count: 0,
        sum_partitions: 50,
        zero_duplicate_active_leases: true,
        ok: true,
      },
      queue_depth: { vault_pending: 5, live_pending: 3, active_leases: 0, quarantined: 0 },
      throughput: {
        window_min: 60,
        committed_stages: 6,
        published_acks: 6,
        ep_per_hour: 12,
      },
      preprod: {
        research: {
          active_count: 1,
          queued_count: 1,
          blocked_count: 0,
          series_covered: 12,
          briefs_count: 88,
          evidence_count: 64,
          summary: "简报 88 份 · 证据 64 份 · 覆盖 12 季",
          summary_en: "88 briefs · 64 evidence · 12 series",
        },
        script: {
          active_count: 1,
          queued_count: 2,
          blocked_count: 2,
          episodes_ready: 48,
          narration_files: 120,
          storyboard_blueprints: 118,
          summary: "脚本 120 份 · 分镜 118 份 · 合规待修 2 集",
          summary_en: "120 scripts · 118 storyboards · 2 compliance blocked",
        },
        assets: {
          active_count: 0,
          queued_count: 0,
          blocked_count: 0,
          curated_assets_total: 320,
          paired_reveal_sets: 42,
          visual_bibles: 28,
          summary: "策展素材 320 件 · 配对 42 组 · 视觉圣经 28 份",
          summary_en: "320 assets · 42 pairs · 28 visual bibles",
        },
        tasks: [
          {
            task_key: "pp-res-1",
            account_id: "acct-alpha",
            series_id: "ser_new_a",
            series_display_name: "New Series A",
            stage: "research",
            state: "in_progress",
            completed_units: 3,
            total_units: 10,
            artifact_summary: "证据矩阵整理中",
            artifact_summary_en: "Building evidence matrix",
            updated_at: nowIso,
          },
          {
            task_key: "pp-scr-1",
            account_id: "acct-alpha",
            series_id: "ser_new_b",
            series_display_name: "New Series B",
            stage: "script",
            state: "blocked",
            completed_units: 2,
            total_units: 8,
            artifact_summary: "待核验合规措辞",
            artifact_summary_en: "Pending compliance check",
            updated_at: nowIso,
          },
          {
            task_key: "pp-ast-1",
            account_id: "acct-beta",
            series_id: "ser_new_c",
            series_display_name: "New Series C",
            stage: "assets",
            state: "planned",
            completed_units: 0,
            total_units: 6,
            artifact_summary: "待提取剪纸素材",
            updated_at: nowIso,
          },
        ],
      },
      accounts: {
        "acct-alpha": {
          account_id: "acct-alpha",
          display_name: "Alpha Studio",
          display_name_en: "Alpha Studio EN",
          series_count: 2,
          total_active: 30,
          total_planned: 0,
          aligned_count: 24,
          vault_pending_count: 3,
          live_pending_count: 2,
          blocked_compliance_count: 2,
          quarantined_count: 0,
          conservation_ok: true,
          action_breakdown: { build_video: 3, swap_video: 2 },
        },
        "acct-beta": {
          account_id: "acct-beta",
          display_name: "Beta Lab",
          display_name_en: "Beta Lab EN",
          series_count: 1,
          total_active: 20,
          total_planned: 0,
          aligned_count: 16,
          vault_pending_count: 2,
          live_pending_count: 1,
          blocked_compliance_count: 0,
          quarantined_count: 0,
          conservation_ok: true,
          action_breakdown: { build_audio: 2, publish_new: 1 },
        },
      },
      nodes: [],
      bottlenecks: [],
      overview: {
        accounts_meta: {
          "acct-alpha": { account_id: "acct-alpha", display_name: "Alpha Studio", display_name_en: "Alpha Studio EN" },
          "acct-beta": { account_id: "acct-beta", display_name: "Beta Lab", display_name_en: "Beta Lab EN" },
        },
        series: [],
      },
    };

    await ingestRawAutoCastLiveFloorSnapshot(env, rawSnap, nowMs, target, { skipAlertDispatch: true });
    const view = await buildAutoCastView(env, nowMs + 5_000, { sub: "101", email: "preprod@example.org" });
    expect(view?.liveFloor?.stages.length).toBe(8);
    expect(view?.liveFloor?.stages.slice(0, 3).map((s) => s.id)).toEqual(["research", "script", "assets"]);
    expect(view?.liveFloor?.stages[1]?.bottleneckKind).toBe("error");
    expect(view?.liveFloor?.stages[1]?.bottleneckLabel).toBe("待修合规");
    expect(view?.liveFloor?.preprodTasks?.length).toBe(3);

    const root = { innerHTML: "", querySelector: () => null, querySelectorAll: () => [] } as unknown as HTMLElement;
    setUiLocale("zh-CN");
    renderAutoCastPage(
      root,
      { generatedAt: nowIso, autoCast: view! },
      { filter: "delivered", search: "", selectedEpisodeKey: null, showPendingQueues: false, notice: "", viewMode: "factory" },
      { onStateChange: () => {}, onTestAlert: async () => {} },
    );
    expect(root.innerHTML).toContain("全链路 8 个生产环节实时分布");
    expect(root.innerHTML).toContain("前期筹备与素材登记台账（3 项）");
    expect(root.innerHTML).toContain("简报 88 份");
    expect(root.innerHTML).toContain("策展素材 320 件");
    expect(root.innerHTML).toContain("待修合规");
    expect(root.innerHTML).toContain("New Series A");
    expect(root.innerHTML).toContain("New Series B");
    expect(root.innerHTML).toContain("New Series C");
    expect(root.innerHTML).toContain("已就绪 ✓");

    setUiLocale("en");
    renderAutoCastPage(
      root,
      { generatedAt: nowIso, autoCast: view! },
      { filter: "delivered", search: "", selectedEpisodeKey: null, showPendingQueues: false, notice: "", viewMode: "factory" },
      { onStateChange: () => {}, onTestAlert: async () => {} },
    );
    expect(root.innerHTML).toContain("8-Stage End-to-End Pipeline Live Status");
    expect(root.innerHTML).toContain("Pre-Production &amp; Asset Registry (3)");
    expect(root.innerHTML).toContain("COMPLIANCE");
    expect(root.innerHTML).toContain("Registered in pre-production");
    expect(root.innerHTML).not.toMatch(/[\u4e00-\u9fff]/);
    setUiLocale("zh-CN");
  });

  it("renders step 8 live sync pace, streaming bar, edition tags, and first/scheduled dates in pending queue", async () => {
    const db = createTestD1();
    const env = makeEnv(db, {
      TENANT_VAULT_KEY: "test-v35-live-pace-dates-vault-key!!",
    });
    const nowMs = Date.parse("2026-12-22T12:45:00Z");
    const nowIso = new Date(nowMs).toISOString();
    const space = await ensureTenantSpace(
      env,
      { tenantSub: "105", tenantEmail: "pace@example.org" },
      nowIso,
    );
    const target = { tenantSub: "105", tenantEmail: "pace@example.org", space };

    const rawSnap = {
      ...buildSampleV3Snapshot(),
      generated_at: nowIso,
      window_min: 60,
      invariants_ok: true,
      conservation_check: {
        total_active: 100,
        aligned_count: 40,
        vault_pending_count: 0,
        live_pending_count: 60,
        blocked_compliance_count: 0,
        quarantined_count: 0,
        sum_partitions: 100,
        zero_duplicate_active_leases: true,
        ok: true,
      },
      queue_depth: { vault_pending: 0, live_pending: 60, active_leases: 0, quarantined: 0 },
      throughput: {
        window_min: 60,
        committed_stages: 0,
        published_acks: 500,
        ep_per_hour: 48,
        by_action: { swap_video: { committed: 0, failed: 0, published_ack: 500, avg_duration_ms: null } },
        live_publish: {
          real_acks_15m: 12,
          real_acks_60m: 48,
          burst_acks_60m: 452,
          rate_per_hour: 48.0,
          median_sec_per_item: 75.0,
          is_actively_syncing: true,
          last_ack_at: nowIso,
          last_ack_age_sec: 15,
          last_ack_title: "Sample Completed Clip",
          eta_hours: 1.3,
          synced_count: 40,
          total_count: 100,
          pending_count: 60,
        },
      },
      overview: {
        accounts_meta: {
          "acct-alpha": { account_id: "acct-alpha", display_name: "Alpha Studio", display_name_en: "Alpha Studio EN" },
        },
        series: [
          {
            account_id: "acct-alpha",
            series_id: "ser_first_ed",
            display_name: "Topic Alpha Overview",
            edition_label: "平面初版",
            edition_label_en: "Paper 1st Ed",
            first_published_at: "2026-11-13",
            scheduled_premiere_date: null,
            planned_count: 2,
            sealed_count: 2,
            live_verified_count: 0,
            live_outdated_count: 2,
            staged_pending_count: 0,
            local_only_count: 0,
            episodes: [
              { id: "01", n: 1, t: "First Ed Clip 1", st: "live_outdated", act: "swap_video", nid: "n111" },
            ],
          },
          {
            account_id: "acct-alpha",
            series_id: "ser_cut_ed",
            display_name: "Topic Alpha Advanced",
            edition_label: "立体剪纸版",
            edition_label_en: "3D Papercut",
            first_published_at: null,
            scheduled_premiere_date: "2026-12-24",
            planned_count: 2,
            sealed_count: 2,
            live_verified_count: 0,
            live_outdated_count: 0,
            staged_pending_count: 2,
            local_only_count: 0,
            episodes: [
              { id: "01", n: 1, t: "Cut Ed Clip 1", st: "staged_pending_publish", act: "publish_new" },
            ],
          },
        ],
      },
    };

    await ingestRawAutoCastLiveFloorSnapshot(env, rawSnap, nowMs, target, { skipAlertDispatch: true });
    const view = await buildAutoCastView(env, nowMs + 5_000, { sub: "105", email: "pace@example.org" });
    const root = { innerHTML: "", querySelector: () => null, querySelectorAll: () => [] } as unknown as HTMLElement;

    setUiLocale("zh-CN");
    renderAutoCastPage(
      root,
      { generatedAt: nowIso, autoCast: view! },
      { filter: "delivered", search: "", selectedEpisodeKey: null, showPendingQueues: false, notice: "", viewMode: "factory" },
      { onStateChange: () => {}, onTestAlert: async () => {} },
    );
    expect(root.innerHTML).toContain("同步中 · 48 篇/时");
    expect(root.innerHTML).toContain("is-streaming");
    expect(root.innerHTML).toContain("约 75s/篇");
    expect(root.innerHTML).toContain("预计 1.3h");
    expect(root.innerHTML).toContain("Sample Completed Clip");
    expect(root.innerHTML).toContain("已同步 40/100 · 待同步 60");
    expect(root.innerHTML).toContain("平面初版");
    expect(root.innerHTML).toContain("立体剪纸版");
    expect(root.innerHTML).toContain("首发 2026-11-13");
    expect(root.innerHTML).toContain("排期 2026-12-24");

    setUiLocale("en");
    renderAutoCastPage(
      root,
      { generatedAt: nowIso, autoCast: view! },
      { filter: "delivered", search: "", selectedEpisodeKey: null, showPendingQueues: false, notice: "", viewMode: "factory" },
      { onStateChange: () => {}, onTestAlert: async () => {} },
    );
    expect(root.innerHTML).toContain("Syncing · 48/h");
    expect(root.innerHTML).toContain("Paper 1st Ed");
    expect(root.innerHTML).toContain("3D Papercut");
    expect(root.innerHTML).toContain("First 2026-11-13");
    expect(root.innerHTML).toContain("Sched 2026-12-24");
    expect(root.innerHTML).not.toMatch(/[\u4e00-\u9fff]/);
    setUiLocale("zh-CN");
  });

  it("explains off-queue busy render slots clearly and surfaces build_video sample episode titles", async () => {
    const db = createTestD1();
    const env = makeEnv(db, {
      TENANT_VAULT_KEY: "test-offqueue-active-clarity-key!",
    });
    const nowMs = Date.parse("2026-12-22T15:10:00Z");
    const nowIso = new Date(nowMs).toISOString();
    const space = await ensureTenantSpace(
      env,
      { tenantSub: "106", tenantEmail: "clarity2@example.org" },
      nowIso,
    );
    const target = { tenantSub: "106", tenantEmail: "clarity2@example.org", space };

    const baseSnap = buildSampleV3Snapshot();
    const baseTp = (baseSnap.throughput || {}) as Record<string, unknown>;
    const offQueueSnap = {
      ...baseSnap,
      generated_at: nowIso,
      active_leases: [],
      nodes: [
        {
          node_id: "ws-m5",
          role: "state-hub+reconciler+render-worker",
          status: "online",
          last_seen_at: nowIso,
          capabilities: ["state-hub", "render"],
          slots: { render_ok: true, render_busy: 3, render_total: 3, tts_ok: true, tts_busy: 0, tts_total: 1 },
        },
      ],
      accounts: {
        "acct-alpha": {
          account_id: "acct-alpha",
          display_name: "Alpha Studio",
          total_active: 10,
          aligned_count: 10,
          vault_pending_count: 0,
          live_pending_count: 0,
          quarantined_count: 0,
          action_breakdown: { build_audio: 0, build_srt: 0, build_video: 0, build_cover: 0, publish_new: 0, swap_video: 0, swap_cover: 0, republish_deleted: 0 },
        },
      },
      conservation_check: {
        total_active: 10,
        aligned_count: 10,
        vault_pending_count: 0,
        live_pending_count: 0,
        quarantined_count: 0,
        blocked_compliance_count: 0,
        sum_partitions: 10,
        zero_duplicate_active_leases: true,
        ok: true,
      },
      throughput: {
        ...baseTp,
        by_action: {
          build_video: { committed: 2, failed: 0, published_ack: 0, avg_duration_ms: null, avg_media_duration_ms: null, avg_rtf: null, sampled_count: 0 },
        },
      },
    };

    await ingestRawAutoCastLiveFloorSnapshot(env, offQueueSnap, nowMs, target, { skipAlertDispatch: true });
    const view = await buildAutoCastView(env, nowMs + 5_000, { sub: "106", email: "clarity2@example.org" });
    const videoStage = view?.liveFloor?.stages.find((s) => s.id === "video");
    expect(videoStage?.activeCount).toBe(3);
    expect(videoStage?.detail).toBe("工位 3/3 占用 · 返修重渲中");
    expect(videoStage?.detailEn).toBe("Slots 3/3 busy · Re-rendering");
    expect(videoStage?.detail).not.toContain("待渲染 0 集");

    const root = { innerHTML: "", querySelector: () => null, querySelectorAll: () => [] } as unknown as HTMLElement;
    setUiLocale("zh-CN");
    renderAutoCastPage(
      root,
      { generatedAt: nowIso, autoCast: view! },
      { filter: "delivered", search: "", selectedEpisodeKey: null, showPendingQueues: false, notice: "", viewMode: "factory" },
      { onStateChange: () => {}, onTestAlert: async () => {} },
    );
    expect(root.innerHTML).toContain("3 集实时运行");
    expect(root.innerHTML).not.toContain("当前无占用槽位");
    expect(root.innerHTML).toContain("3 个后台工位运行中");
    expect(root.innerHTML).toContain("未登记单集租约");
    expect(root.innerHTML).not.toContain("上一批剧集刚入库");

    setUiLocale("en");
    renderAutoCastPage(
      root,
      { generatedAt: nowIso, autoCast: view! },
      { filter: "delivered", search: "", selectedEpisodeKey: null, showPendingQueues: false, notice: "", viewMode: "factory" },
      { onStateChange: () => {}, onTestAlert: async () => {} },
    );
    expect(root.innerHTML).toContain("3 Running Now");
    expect(root.innerHTML).toContain("3 background slot(s) active");
    expect(root.innerHTML).not.toMatch(/[\u4e00-\u9fff]/);

    // When a build_video lease exists, Step 6 surfaces sampleEpisodes and Active Episodes lists the row.
    const leasedSnap = {
      ...offQueueSnap,
      active_leases: [
        {
          lease_id: "remed_demo_1",
          episode_key: "acct-alpha:demo_ser:ep01",
          account_id: "acct-alpha",
          series_display_name: "Demo Series",
          title: "Sample Active Render Ep",
          action_kind: "build_video",
          worker_node: "ws-m5",
          claimed_at: nowIso,
        },
      ],
    };
    await ingestRawAutoCastLiveFloorSnapshot(env, leasedSnap, nowMs + 10_000, target, { skipAlertDispatch: true });
    const leasedView = await buildAutoCastView(env, nowMs + 15_000, { sub: "106", email: "clarity2@example.org" });
    expect(leasedView?.liveFloor?.stages.find((s) => s.id === "video")?.sampleEpisodes).toEqual(["Sample Active Render Ep"]);
    setUiLocale("zh-CN");
    renderAutoCastPage(
      root,
      { generatedAt: new Date(nowMs + 15_000).toISOString(), autoCast: leasedView! },
      { filter: "delivered", search: "", selectedEpisodeKey: null, showPendingQueues: false, notice: "", viewMode: "factory" },
      { onStateChange: () => {}, onTestAlert: async () => {} },
    );
    expect(root.innerHTML).toContain("正在制作的单集（1 集）");
    expect(root.innerHTML).toContain("Sample Active Render Ep");
    expect(root.innerHTML).toContain("另有 2 个旁路工位运行中");
    setUiLocale("zh-CN");
  });

  it("renders 6-sub-engine SemVer watermarks and 7-tier surgical upgrade routing with full zh-CN/en parity", async () => {
    const db = createTestD1();
    const env = makeEnv(db, {
      TENANT_VAULT_KEY: "test-edition-telemetry-parity-key!",
    });
    const nowMs = Date.parse("2026-12-22T22:00:00Z");
    const nowIso = new Date(nowMs).toISOString();
    const space = await ensureTenantSpace(
      env,
      { tenantSub: "108", tenantEmail: "editions@example.org" },
      nowIso,
    );
    const target = { tenantSub: "108", tenantEmail: "editions@example.org", space };

    const snapWithEditions = {
      ...buildSampleV3Snapshot(),
      generated_at: nowIso,
      edition_telemetry: {
        schema: "opl.production_edition_telemetry.v1",
        generatedAt: nowIso,
        targetEdition: "2.4",
        targetEditionCode: "Std 2.4",
        headTargetEdition: "2.6",
        headTargetEditionCode: "Std 2.6",
        totalAnimations: 100,
        vaultAtTargetCount: 100,
        vaultBelowTargetCount: 0,
        vaultAtTargetPct: 100,
        vaultAtHeadCount: 92,
        vaultBelowHeadCount: 8,
        vaultAtHeadPct: 92.0,
        vaultByEdition: { "2.6": 92, "2.4": 8 },
        subEnginesOrder: [
          "asset_engine",
          "stage_engine",
          "voice_engine",
          "subtitle_engine",
          "qa_engine",
          "package_engine",
        ],
        surgicalActionsOrder: [
          "no_op",
          "publish_swap_only",
          "metadata_or_qa_only",
          "cover_only",
          "subtitle_and_film_only",
          "stage_and_film_only",
          "revoice_and_render",
        ],
        subEngineUpgradePlanCounts: {
          no_op: 60,
          publish_swap_only: 32,
          metadata_or_qa_only: 0,
          cover_only: 0,
          subtitle_and_film_only: 8,
          stage_and_film_only: 0,
          revoice_and_render: 0,
        },
        subEngines: {
          asset_engine: {
            engineId: "asset_engine",
            labelZh: "剪纸视觉资产引擎",
            labelEn: "Papercut & Skeletal Asset Engine",
            latestSemver: "2.1.0",
            latestSemverLabel: "v1.4.0 / v2.1.0",
            upgradeCostAction: "stage_and_film_only",
            totalCount: 100,
            readyCount: 100,
            laggingCount: 0,
            readyPct: 100,
            bySemver: { "2.1.0": 70, "1.4.0": 30 },
          },
          stage_engine: {
            engineId: "stage_engine",
            labelZh: "舞台动画与运镜引擎",
            labelEn: "2.5D Stage & Camera Engine",
            latestSemver: "2.5.0",
            latestSemverLabel: "v2.5.0",
            upgradeCostAction: "stage_and_film_only",
            totalCount: 100,
            readyCount: 100,
            laggingCount: 0,
            readyPct: 100,
            bySemver: { "2.5.0": 100 },
          },
          voice_engine: {
            engineId: "voice_engine",
            labelZh: "配音与韵律母带引擎",
            labelEn: "VoxCPM2 Voice & Prosody Engine",
            latestSemver: "2.5.0",
            latestSemverLabel: "v2.5.0",
            upgradeCostAction: "revoice_and_render",
            totalCount: 100,
            readyCount: 100,
            laggingCount: 0,
            readyPct: 100,
            bySemver: { "2.5.0": 100 },
          },
          subtitle_engine: {
            engineId: "subtitle_engine",
            labelZh: "字幕对齐与多语排版引擎",
            labelEn: "Verbatim & Micro-Badge Subtitle Engine",
            latestSemver: "2.6.0",
            latestSemverLabel: "v2.6.0",
            upgradeCostAction: "subtitle_and_film_only",
            totalCount: 100,
            readyCount: 92,
            laggingCount: 8,
            readyPct: 92,
            bySemver: { "2.6.0": 92, "2.2.0": 8 },
          },
          qa_engine: {
            engineId: "qa_engine",
            labelZh: "质控与平台合规引擎",
            labelEn: "50-Pt Motion QA & Compliance Engine",
            latestSemver: "2.5.0",
            latestSemverLabel: "v2.5.0",
            upgradeCostAction: "metadata_or_qa_only",
            totalCount: 100,
            readyCount: 100,
            laggingCount: 0,
            readyPct: 100,
            bySemver: { "2.5.0": 100 },
          },
          package_engine: {
            engineId: "package_engine",
            labelZh: "封面与交付封装引擎",
            labelEn: "4:3 Locked Poster & Packaging Engine",
            latestSemver: "2.5.0",
            latestSemverLabel: "v2.5.0",
            upgradeCostAction: "cover_only",
            totalCount: 100,
            readyCount: 100,
            laggingCount: 0,
            readyPct: 100,
            bySemver: { "2.5.0": 100 },
          },
        },
        accounts: {
          "acct-alpha": {
            displayName: "科普主号",
            targetEdition: "2.4",
            headTargetEdition: "2.6",
            headTargetEditionCode: "Std 2.6",
            totalAnimations: 70,
            vaultAtTargetCount: 70,
            vaultBelowTargetCount: 0,
            vaultAtTargetPct: 100,
            vaultAtHeadCount: 62,
            vaultBelowHeadCount: 8,
            vaultAtHeadPct: 88.57,
            vaultByEdition: { "2.6": 62, "2.4": 8 },
            subEngineUpgradePlanCounts: {
              no_op: 38,
              publish_swap_only: 24,
              subtitle_and_film_only: 8,
            },
            subEngines: {
              subtitle_engine: {
                engineId: "subtitle_engine",
                latestSemver: "2.6.0",
                latestSemverLabel: "v2.6.0",
                totalCount: 70,
                readyCount: 62,
                laggingCount: 8,
                readyPct: 88.6,
                bySemver: { "2.6.0": 62, "2.2.0": 8 },
              },
            },
          },
          "acct-pro": {
            displayName: "专业号",
            targetEdition: "2.4",
            headTargetEdition: "2.6",
            headTargetEditionCode: "Std 2.6",
            totalAnimations: 30,
            vaultAtTargetCount: 30,
            vaultBelowTargetCount: 0,
            vaultAtTargetPct: 100,
            vaultAtHeadCount: 30,
            vaultBelowHeadCount: 0,
            vaultAtHeadPct: 100,
            vaultByEdition: { "2.6": 30 },
            subEngineUpgradePlanCounts: {
              no_op: 22,
              publish_swap_only: 8,
            },
            subEngines: {
              subtitle_engine: {
                engineId: "subtitle_engine",
                latestSemver: "2.6.0",
                latestSemverLabel: "v2.6.0",
                totalCount: 30,
                readyCount: 30,
                laggingCount: 0,
                readyPct: 100,
                bySemver: { "2.6.0": 30 },
              },
            },
          },
        },
      },
    };

    await ingestRawAutoCastLiveFloorSnapshot(env, snapWithEditions, nowMs, target, { skipAlertDispatch: true });
    const view = await buildAutoCastView(env, nowMs + 2_000, { sub: "108", email: "editions@example.org" });
    expect(view?.liveFloor?.v3Snapshot?.edition_telemetry?.vaultAtHeadCount).toBe(92);

    const root = { innerHTML: "", querySelector: () => null, querySelectorAll: () => [] } as unknown as HTMLElement;
    setUiLocale("zh-CN");
    renderAutoCastPage(
      root,
      { generatedAt: nowIso, autoCast: view! },
      { filter: "delivered", search: "", selectedEpisodeKey: null, showPendingQueues: false, notice: "", viewMode: "factory" },
      { onStateChange: () => {}, onTestAlert: async () => {} },
    );
    expect(root.innerHTML).toContain("六大子引擎 SemVer 水位与最小代价升级路由");
    expect(root.innerHTML).toContain("Std 2.6 达标 92/100 (92%)");
    expect(root.innerHTML).toContain("重配音欠账 0 集 · 100% 零配音路由");
    expect(root.innerHTML).toContain("v2.6.0 · 92");
    expect(root.innerHTML).toContain("Std 2.6 62/70");
    expect(root.innerHTML).toContain("Std 2.6 30/30");

    // Account filter scopes the panel down to acct-alpha (62/70)
    renderAutoCastPage(
      root,
      { generatedAt: nowIso, autoCast: view! },
      {
        filter: "delivered",
        search: "",
        selectedEpisodeKey: null,
        showPendingQueues: false,
        notice: "",
        viewMode: "factory",
        liveAccountFilter: "acct-alpha",
      },
      { onStateChange: () => {}, onTestAlert: async () => {} },
    );
    expect(root.innerHTML).toContain("Std 2.6 达标 62/70 (88.6%)");

    // English locale: 100% CJK-free
    setUiLocale("en");
    renderAutoCastPage(
      root,
      { generatedAt: nowIso, autoCast: view! },
      { filter: "delivered", search: "", selectedEpisodeKey: null, showPendingQueues: false, notice: "", viewMode: "factory" },
      { onStateChange: () => {}, onTestAlert: async () => {} },
    );
    expect(root.innerHTML).toContain("6-Sub-Engine SemVer Watermarks &amp; Surgical Upgrade Routing");
    expect(root.innerHTML).toContain("Std 2.6 Ready 92/100 (92%)");
    expect(root.innerHTML).toContain("0 Re-Voice Debt · 100% Zero-TTS");
    expect(root.innerHTML).not.toMatch(/[\u4e00-\u9fff]/);
    setUiLocale("zh-CN");
  });

  it("prefers recent_sealed, denoises recent_events fallback, and normalizes slot worker_node IDs", () => {
    const raw = buildSampleV3Snapshot();
    raw.recent_events = [
      {
        event_id: 1,
        event_type: "claimed",
        episode_key: "acct-alpha:s01:e01",
        account_id: "acct-alpha",
        series_id: "s01",
        series_display_name: "Series 1",
        title: "Claimed Noise",
        action_kind: "build_video",
        worker_node: "ws-m5-render-slot-1",
        created_at: "2026-12-22T06:59:00Z",
      },
      {
        event_id: 2,
        event_type: "retried",
        episode_key: "acct-alpha:s01:e02",
        account_id: "acct-alpha",
        series_id: "s01",
        series_display_name: "Series 1",
        title: "Retried Noise",
        action_kind: "build_audio",
        worker_node: "ws-4090-voice-slot-0",
        created_at: "2026-12-22T06:58:00Z",
      },
      {
        event_id: 3,
        event_type: "committed",
        episode_key: "acct-alpha:s01:e03",
        account_id: "acct-alpha",
        series_id: "s01",
        series_display_name: "Series 1",
        title: "Completed Video",
        action_kind: "build_video",
        worker_node: "ws-m5-render-slot-2",
        created_at: "2026-12-22T06:57:00Z",
      },
      {
        event_id: 4,
        event_type: "committed",
        episode_key: "acct-alpha:s01:e03",
        account_id: "acct-alpha",
        series_id: "s01",
        series_display_name: "Series 1",
        title: "Duplicate Earlier Event",
        action_kind: "build_srt",
        worker_node: "ws-3090-render-slot-0",
        created_at: "2026-12-22T06:56:00Z",
      },
    ];
    const normFallback = normalizeV3SnapshotToLiveFloor(raw, "2026-12-22T07:00:05Z")!;
    expect(normFallback.activeEpisodes).toHaveLength(1);
    expect(normFallback.activeEpisodes[0]?.episodeTitle).toBe("Completed Video");
    expect(normFallback.activeEpisodes[0]?.nodeId).toBe("WS-M5");

    raw.recent_sealed = [
      {
        event_id: 99,
        event_type: "committed",
        episode_key: "acct-pro:sky:02",
        account_id: "acct-pro",
        series_id: "sky",
        series_display_name: "Sky Ledger",
        title: "Sealed Ep 02",
        action_kind: "build_video",
        worker_node: "ws-4090-render-slot-1",
        created_at: "2026-12-22T06:59:59Z",
      },
    ];
    const normSealed = normalizeV3SnapshotToLiveFloor(raw, "2026-12-22T07:00:05Z")!;
    expect(normSealed.activeEpisodes).toHaveLength(1);
    expect(normSealed.activeEpisodes[0]?.episodeTitle).toBe("Sealed Ep 02");
    expect(normSealed.activeEpisodes[0]?.nodeId).toBe("WS-4090");
  });

  it("attributes overflow voice leases and synthesizes active GPU voice slots on WS-4090 / WS-3090", () => {
    const raw = buildSampleV3Snapshot();
    raw.nodes = [
      {
        node_id: "WS-M5",
        role: "state-hub,render",
        status: "online",
        slots: { render_busy: 0, render_total: 2, tts_busy: 0, tts_total: 0 },
      },
      {
        node_id: "WS-4090",
        role: "gpu,render,tts",
        status: "online",
        slots: { render_busy: 0, render_total: 2, tts_busy: 1, tts_total: 2, gpu_util_pct: 95, vram_used_mib: 14848, vram_total_mib: 24576 },
      },
      {
        node_id: "WS-3090",
        role: "gpu,render,tts",
        status: "online",
        slots: { render_busy: 0, render_total: 2, tts_busy: 0, tts_total: 2, gpu_util_pct: 82, vram_used_mib: 12288, vram_total_mib: 24576 },
      },
    ];
    raw.active_leases = [
      {
        lease_id: "L-voice-1",
        episode_key: "acct-alpha:s01:e09",
        account_id: "acct-alpha",
        action_kind: "build_audio",
        worker_node: "ws-m5-voice-slot-0",
        claimed_at: "2026-12-22T06:59:10Z",
      },
    ];
    const norm = normalizeV3SnapshotToLiveFloor(raw, "2026-12-22T07:00:05Z")!;
    const n4090 = norm.nodes.find((n) => n.nodeId === "WS-4090")!;
    const n3090 = norm.nodes.find((n) => n.nodeId === "WS-3090")!;
    expect(n4090.slotItems?.some((si) => si.slotLabel.startsWith("配音") && si.busy)).toBe(true);
    expect(n3090.slotItems?.some((si) => si.slotLabel.startsWith("配音") && si.busy)).toBe(true);
    expect(n3090.voiceBusy).toBe(1);
    expect(norm.activeEpisodes.find((e) => e.key === "lease:L-voice-1")?.nodeId).toBe("WS-4090");
  });

  it("downgrades recovered fail_* bottlenecks to perf hints while keeping real failures as warnings", () => {
    const raw = buildSampleV3Snapshot();
    const audioBn = {
      code: "fail_build_audio",
      level: "warn",
      stage: "build_audio",
      title: "AI 配音合成近 60 分钟失败 18 次",
      title_en: "AI Voiceover failed 18 times in 60m",
      detail: "历史窗口曾出现失败",
      detail_en: "Failures occurred earlier in window",
    };
    raw.bottlenecks = [
      audioBn,
      {
        code: "fail_build_srt",
        level: "critical",
        stage: "build_srt",
        title: "字幕时间轴对齐失败 3 次",
        title_en: "Subtitle Alignment failed 3 times",
        detail: "仍在重试",
        detail_en: "Still retrying",
      },
      {
        code: "retry_build_srt",
        level: "warn",
        stage: "build_srt",
        title: "字幕正在重试",
        title_en: "Subtitle retrying",
        detail: "Retry active",
        detail_en: "Retry active",
      },
    ];
    raw.recent_events = [
      {
        event_id: 10,
        event_type: "failed",
        episode_key: "acct-alpha:s01:e01",
        account_id: "acct-alpha",
        series_id: "s01",
        series_display_name: "Series 1",
        title: "Older Audio Failure",
        action_kind: "build_audio",
        worker_node: "ws-4090-voice-slot-0",
        created_at: "2026-12-22T06:20:00Z",
      },
      {
        event_id: 11,
        event_type: "committed",
        episode_key: "acct-alpha:s01:e01",
        account_id: "acct-alpha",
        series_id: "s01",
        series_display_name: "Series 1",
        title: "Recovered Audio Commit",
        action_kind: "build_audio",
        worker_node: "ws-4090-voice-slot-0",
        created_at: "2026-12-22T06:55:00Z",
      },
    ];
    const norm = normalizeV3SnapshotToLiveFloor(raw, "2026-12-22T07:00:05Z")!;
    const audioAlert = norm.alerts?.find((a) => a.id === "fail_build_audio");
    const srtAlert = norm.alerts?.find((a) => a.id === "fail_build_srt");
    expect(audioAlert?.level).toBe("perf");
    expect(audioAlert?.detail).toContain("近窗口已连续恢复成功 4 次");
    expect(audioAlert?.detailEn).toContain("Recovered with 4 recent completions");
    expect(srtAlert?.level).toBe("critical");
    expect(norm.stages.find((s) => s.id === "audio")?.bottleneckKind).not.toBe("error");
    expect(norm.stages.find((s) => s.id === "srt")?.bottleneckKind).toBe("error");

    // When a trailing failure is newer than the last commit, fail_build_audio stays warn
    const rawTrailing = buildSampleV3Snapshot();
    rawTrailing.bottlenecks = [audioBn];
    rawTrailing.recent_events = [
      {
        event_id: 21,
        event_type: "committed",
        episode_key: "acct-alpha:s01:e01",
        account_id: "acct-alpha",
        series_id: "s01",
        series_display_name: "Series 1",
        title: "Older Commit",
        action_kind: "build_audio",
        worker_node: "ws-4090-voice-slot-0",
        created_at: "2026-12-22T06:50:00Z",
      },
      {
        event_id: 22,
        event_type: "failed",
        episode_key: "acct-alpha:s01:e02",
        account_id: "acct-alpha",
        series_id: "s01",
        series_display_name: "Series 1",
        title: "Fresh Failure",
        action_kind: "build_audio",
        worker_node: "ws-4090-voice-slot-0",
        created_at: "2026-12-22T06:59:00Z",
      },
    ];
    const normTrailing = normalizeV3SnapshotToLiveFloor(rawTrailing, "2026-12-22T07:00:05Z")!;
    expect(normTrailing.alerts?.find((a) => a.id === "fail_build_audio")?.level).toBe("warn");

    // When quarantined_count > 0, fail_build_audio stays warn
    const rawQ = buildSampleV3Snapshot();
    (rawQ.conservation_check as Record<string, unknown>).quarantined_count = 1;
    rawQ.bottlenecks = [audioBn];
    rawQ.recent_events = raw.recent_events;
    const normQ = normalizeV3SnapshotToLiveFloor(rawQ, "2026-12-22T07:00:05Z")!;
    expect(normQ.alerts?.find((a) => a.id === "fail_build_audio")?.level).toBe("warn");
  });

  it("wraps factory cards in collapsible reorderable deck with sub_engines after nodes/finished and zero CJK leaks in English", async () => {
    const db = createTestD1();
    const env = makeEnv(db, {
      TENANT_VAULT_KEY: "test-factory-deck-layout-key!!",
    });
    const nowMs = Date.parse("2026-12-22T14:00:00Z");
    const nowIso = new Date(nowMs).toISOString();
    const space = await ensureTenantSpace(env, { tenantSub: "109", tenantEmail: "deck@example.org" }, nowIso);
    const target = { tenantSub: "109", tenantEmail: "deck@example.org", space };
    const snap = buildSampleV3Snapshot();
    snap.preprod = {
      research: { active_count: 1, queued_count: 0, blocked_count: 0, series_covered: 1, summary: "OK", summary_en: "OK" },
      script: { active_count: 0, queued_count: 0, blocked_count: 0, episodes_ready: 10, summary: "OK", summary_en: "OK" },
      assets: { active_count: 0, queued_count: 0, blocked_count: 0, curated_assets_total: 10, summary: "OK", summary_en: "OK" },
      tasks: [
        {
          task_id: "pp-1",
          account_id: "acct-alpha",
          series_id: "s01",
          series_display_name: "Series Alpha",
          stage: "research",
          state: "in_progress",
          completed_units: 1,
          total_units: 2,
          artifact_summary: "Draft brief",
          artifact_summary_en: "Draft brief",
        },
      ],
    };
    snap.edition_telemetry = {
      targetEdition: "2.4",
      targetEditionCode: "Std 2.4",
      headTargetEdition: "2.6",
      headTargetEditionCode: "Std 2.6",
      totalAnimations: 10,
      vaultAtTargetCount: 10,
      vaultBelowTargetCount: 0,
      vaultAtHeadCount: 10,
      vaultBelowHeadCount: 0,
      vaultAtHeadPct: 100,
      vaultByEdition: { "2.6": 10 },
      subEngineUpgradePlanCounts: { no_op: 10 },
      subEngines: {
        asset_engine: { totalCount: 10, readyCount: 10, laggingCount: 0, latestSemver: "2.6.0", bySemver: { "2.6.0": 10 } },
      },
      accounts: {
        "acct-alpha": {
          totalAnimations: 10,
          vaultAtTargetCount: 10,
          vaultAtHeadCount: 10,
          vaultAtHeadPct: 100,
        },
      },
    };
    await ingestRawAutoCastLiveFloorSnapshot(env, snap, nowMs, target, { skipAlertDispatch: true });
    const view = await buildAutoCastView(env, nowMs + 1000, { sub: "109", email: "deck@example.org" });
    const root = { innerHTML: "", querySelector: () => null, querySelectorAll: () => [] } as unknown as HTMLElement;

    setUiLocale("zh-CN");
    renderAutoCastPage(
      root,
      { generatedAt: nowIso, autoCast: view! },
      { filter: "delivered", search: "", selectedEpisodeKey: null, showPendingQueues: false, notice: "", viewMode: "factory" },
      { onStateChange: () => {}, onTestAlert: async () => {} },
    );
    const html = root.innerHTML;
    expect(html).toContain('id="ac-lf-card-deck"');
    expect(html).toContain('id="ac-lf-card-preprod" class="ac-lf-deck-card is-collapsed"');
    expect(html).toContain('id="ac-lf-card-sub_engines" class="ac-lf-deck-card is-collapsed"');
    expect(html).toContain('id="ac-lf-card-pools" class="ac-lf-deck-card is-collapsed"');
    expect(html).toContain('hidden="until-found"');
    expect(html.indexOf('data-lf-card="sub_engines"')).toBeGreaterThan(html.indexOf('data-lf-card="nodes"'));
    expect(html.indexOf('data-lf-card="sub_engines"')).toBeGreaterThan(html.indexOf('data-lf-card="finished"'));

    // Filtering research auto-expands preprod; custom order & collapsed state respected
    renderAutoCastPage(
      root,
      { generatedAt: nowIso, autoCast: view! },
      {
        filter: "delivered",
        search: "",
        selectedEpisodeKey: null,
        showPendingQueues: false,
        notice: "",
        viewMode: "factory",
        liveStageFilter: "research",
        factoryCardOrder: ["sub_engines", "nodes"],
        factoryCollapsedCards: ["nodes"],
      },
      { onStateChange: () => {}, onTestAlert: async () => {} },
    );
    expect(root.innerHTML).toContain('id="ac-lf-card-preprod" class="ac-lf-deck-card "');
    expect(root.innerHTML).toContain('id="ac-lf-card-nodes" class="ac-lf-deck-card is-collapsed"');
    expect(root.innerHTML.indexOf('data-lf-card="sub_engines"')).toBeLessThan(root.innerHTML.indexOf('data-lf-card="nodes"'));

    // English mode zero CJK leaks
    setUiLocale("en");
    renderAutoCastPage(
      root,
      { generatedAt: nowIso, autoCast: view! },
      { filter: "delivered", search: "", selectedEpisodeKey: null, showPendingQueues: false, notice: "", viewMode: "factory" },
      { onStateChange: () => {}, onTestAlert: async () => {} },
    );
    expect(root.innerHTML).toContain("Collapse All");
    expect(root.innerHTML).toContain("Reset Layout");
    expect(root.innerHTML).not.toMatch(/[\u4e00-\u9fff]/);
    setUiLocale("zh-CN");
  });

  it("orders workstations with master Mac mini first, then GPU stations, publish host, and portable nodes", () => {
    const raw = buildSampleV3Snapshot();
    raw.nodes = [
      { node_id: "PUB-03", role: "publisher+render-worker", status: "online", slots: { publish_profiles: 3, render_total: 2 } },
      { node_id: "WS-3090", role: "tts-worker+render-worker", status: "online", slots: { tts_total: 1, render_total: 2 } },
      { node_id: "WS-4090", role: "tts-worker+render-worker", status: "online", slots: { tts_total: 1, render_total: 2 } },
      { node_id: "WS-M4MAX", role: "render-worker", status: "offline", slots: { render_total: 5 } },
      { node_id: "WS-M5", role: "state-hub+reconciler+render-worker", status: "online", slots: { tts_total: 1, render_total: 3 } },
    ];
    const norm = normalizeV3SnapshotToLiveFloor(raw, "2026-12-22T07:00:05Z")!;
    expect(norm.nodes.map((n) => n.nodeId)).toEqual(["WS-M5", "WS-4090", "WS-3090", "PUB-03", "WS-M4MAX"]);

    const view = {
      liveFloor: { ...norm, nodes: [...norm.nodes].reverse() },
      reconciledSeries: [],
    } as unknown as AutoCastView;
    const html = buildAutoCastLiveFloorHtml(view, {
      filter: "delivered",
      search: "",
      selectedEpisodeKey: null,
      showPendingQueues: false,
      notice: "",
      viewMode: "factory",
    });
    const iM5 = html.indexOf('data-lf-node="WS-M5"');
    const i4090 = html.indexOf('data-lf-node="WS-4090"');
    const i3090 = html.indexOf('data-lf-node="WS-3090"');
    const iPub = html.indexOf('data-lf-node="PUB-03"');
    const iM4 = html.indexOf('data-lf-node="WS-M4MAX"');
    expect(iM5).toBeGreaterThan(0);
    expect(iM5).toBeLessThan(i4090);
    expect(i4090).toBeLessThan(i3090);
    expect(i3090).toBeLessThan(iPub);
    expect(iPub).toBeLessThan(iM4);
  });

  it("surfaces compute node sub_engines, conservative min-SemVer merge, version fence status, and hot_reload_protocol in zh-CN & en", () => {
    const raw = buildSampleV3Snapshot();
    raw.nodes = [
      // Two rows mapping to WS-4090 with differing subtitle_engine -> conservative min SemVer (2.5.0) wins -> lagging!
      {
        node_id: "ws-4090",
        role: "render-worker",
        status: "online",
        runtime_manifest_sha256: "49a358cb9cfc56ba",
        slots: {
          render_ok: true,
          render_total: 2,
          subprocess_mode: true,
          hot_reload_protocol: "manifest_pgid_respawn_v1",
          render_manifest_sha256: "3a96118f3c5f6e88",
          paper_theatre_sha256: "d145ab43dc8e9689",
          sub_engines: {
            subtitle_engine: "2.6.0",
            stage_engine: "2.5.0",
            qa_engine: "2.5.0",
          },
        },
      },
      {
        node_id: "WS-4090",
        role: "tts-worker",
        status: "online",
        slots: {
          tts_ok: true,
          tts_total: 1,
          subprocess_mode: true,
          sub_engines: {
            voice_engine: "2.5.0",
            subtitle_engine: "2.5.0",
          },
        },
      },
      {
        node_id: "ws-3090",
        role: "tts-worker+render-worker",
        status: "online",
        runtime_manifest_sha256: "49a358cb9cfc56ba",
        slots: {
          render_ok: true,
          render_total: 2,
          tts_ok: true,
          tts_total: 1,
          subprocess_mode: true,
          hot_reload_protocol: "manifest_pgid_respawn_v1",
          render_manifest_sha256: "3a96118f3c5f6e88",
          paper_theatre_sha256: "d145ab43dc8e9689",
          sub_engines: {
            subtitle_engine: "2.6.0",
            voice_engine: "2.5.0",
            stage_engine: "2.5.0",
            qa_engine: "2.5.0",
            package_engine: "2.5.0",
            asset_engine: "2.1.0",
          },
        },
      },
    ];

    const norm = normalizeV3SnapshotToLiveFloor(raw, "2026-12-23T00:55:00Z")!;
    const n4090 = norm.nodes.find((n) => n.nodeId === "WS-4090")!;
    const n3090 = norm.nodes.find((n) => n.nodeId === "WS-3090")!;
    expect(n4090.subEngines?.subtitle_engine).toBe("2.5.0");
    expect(n4090.versionFenceState).toBe("lagging");
    expect(n4090.laggingSubEngines).toContain("subtitle_engine:2.5.0<2.6.0");
    expect(n4090.hotReloadProtocol).toBe("manifest_pgid_respawn_v1");
    expect(n4090.subprocessMode).toBe(true);

    expect(n3090.versionFenceState).toBe("aligned");
    expect(n3090.laggingSubEngines).toEqual([]);
    expect(n3090.hotReloadProtocol).toBe("manifest_pgid_respawn_v1");

    const view = { liveFloor: norm, reconciledSeries: [] } as unknown as AutoCastView;
    const zhHtml = buildAutoCastLiveFloorHtml(view, {
      filter: "delivered",
      search: "",
      selectedEpisodeKey: null,
      showPendingQueues: false,
      notice: "",
      viewMode: "factory",
    });
    expect(zhHtml).toContain('data-lf-node-runtime="WS-3090"');
    expect(zhHtml).toContain("热重载 · pgid_v1");
    expect(zhHtml).toContain("栅栏对齐");
    expect(zhHtml).toContain("栅栏拦截 (1)");
    expect(zhHtml).toContain("字幕 v2.6.0");
    // Proactive top alert bar automatically surfaces a "warn" (需留意) notice for online lagging WS-4090
    const fenceAlert = (norm.alerts || []).find((a) => a.id.startsWith("v3_version_fence_lagging:"));
    expect(fenceAlert).toBeDefined();
    expect(fenceAlert?.level).toBe("warn");
    expect(fenceAlert?.title).toContain("WS-4090");
    expect(zhHtml).toContain("需留意");
    expect(zhHtml).toContain("在线算力节点 WS-4090 子引擎版本落后，已被版本栅栏自动拦截");

    setUiLocale("en");
    const enHtml = buildAutoCastLiveFloorHtml(view, {
      filter: "delivered",
      search: "",
      selectedEpisodeKey: null,
      showPendingQueues: false,
      notice: "",
      viewMode: "factory",
    });
    expect(enHtml).toContain("Hot-Reload · pgid_v1");
    expect(enHtml).toContain("Fence OK");
    expect(enHtml).toContain("Fenced (1)");
    expect(enHtml).toContain("Sub v2.6.0");
    expect(enHtml).toContain("ATTENTION");
    expect(enHtml).toContain("Online compute node WS-4090 sub-engine lagging");
    expect(enHtml).not.toMatch(/[\u4e00-\u9fff]/);
    setUiLocale("zh-CN");

    // Sleeping / offline nodes with lagging cached sub_engines must NOT trigger a top alert bar warning
    const sleepingRaw = buildSampleV3Snapshot();
    sleepingRaw.alerts = [];
    sleepingRaw.bottlenecks = [];
    sleepingRaw.nodes = [
      {
        node_id: "ws-3090",
        role: "tts-worker+render-worker",
        status: "sleeping",
        slots: {
          render_total: 2,
          sub_engines: { subtitle_engine: "2.5.0" },
        },
      },
      {
        node_id: "ws-4090",
        role: "tts-worker+render-worker",
        status: "online",
        slots: {
          render_ok: true,
          render_total: 2,
          sub_engines: { subtitle_engine: "2.6.0", voice_engine: "2.5.0", stage_engine: "2.5.0" },
        },
      },
    ];
    const sleepingNorm = normalizeV3SnapshotToLiveFloor(sleepingRaw, "2026-12-23T01:25:00Z")!;
    expect((sleepingNorm.alerts || []).some((a) => a.id.startsWith("v3_version_fence_lagging:"))).toBe(false);
  });

  it("pushes an HPKE-encrypted OPL Link notification via deadman patrol only after an online compute node lags >15m, without duplicate spam or email noise", async () => {
    expect(AUTOCAST_FENCE_LAG_DEADMAN_MINUTES).toBe(15);

    // Ephemeral P-256 APNs JWT signing key + X25519 OPL Link device keypair
    const kp = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign"]);
    const pkcs8 = new Uint8Array(await crypto.subtle.exportKey("pkcs8", kp.privateKey));
    const b64 = Buffer.from(pkcs8).toString("base64").replace(/(.{64})/g, "$1\n");
    const pemHeader = ["-----BEGIN", " PRIVATE KEY-----"].join("");
    const pemFooter = ["-----END", " PRIVATE KEY-----"].join("");
    const testPem = `${pemHeader}\n${b64}\n${pemFooter}`;

    const ownerPriv = crypto.getRandomValues(new Uint8Array(32));
    const ownerPubB64 = encodeBase64UrlNoPad(x25519BasePoint(ownerPriv));
    const otherPriv = crypto.getRandomValues(new Uint8Array(32));
    const otherPubB64 = encodeBase64UrlNoPad(x25519BasePoint(otherPriv));

    let emailSendCalls = 0;
    const db = createTestD1();
    const env = makeEnv(db, {
      TENANT_VAULT_KEY: "test-v3-fence-lag-deadman-key-32b!!",
      APNS_TEAM_ID: "TEAM123456",
      APNS_KEY_ID: "KEY1234567",
      APNS_PRIVATE_KEY: testPem,
      APNS_BUNDLE_ID: "org.onepersonlab.link",
      ALERT_EMAIL: {
        async send() {
          emailSendCalls += 1;
          return { messageId: "test_email_1" };
        },
      },
    });

    const t0 = Date.parse("2026-12-23T02:00:00Z");
    const t0Iso = new Date(t0).toISOString();

    const settings = defaultAlertSettings(env);
    settings.oplLinkPush.enabled = true;
    settings.oplLinkPush.targets = [
      {
        id: "cloud:fence@example.org:ios-owner",
        name: "Owner iPhone",
        apnsToken: "aa".repeat(32),
        publicKey: ownerPubB64,
        sandbox: false,
        enabled: true,
        source: "opl_cloud",
        accountEmail: "fence@example.org",
      },
      {
        id: "cloud:other@example.org:ios-other",
        name: "Other Tenant iPhone",
        apnsToken: "cc".repeat(32),
        publicKey: otherPubB64,
        sandbox: false,
        enabled: true,
        source: "opl_cloud",
        accountEmail: "other@example.org",
      },
    ];
    await saveAlertSettings(env, settings, "fence@example.org", t0Iso);

    const space = await ensureTenantSpace(
      env,
      { tenantSub: "115", tenantEmail: "fence@example.org" },
      t0Iso,
    );
    const target = { tenantSub: "115", tenantEmail: "fence@example.org", space };

    const deliveredApns: Array<{ token: string; body: string }> = [];
    const apnsTransport = async (_host: string, apnsToken: string, _headers: Record<string, string>, body: string) => {
      deliveredApns.push({ token: apnsToken, body });
      return { ok: true, status: 200 };
    };

    const makeFenceSnap = (
      tsMs: number,
      ws4090Ver: string,
      ws4090Status: "online" | "sleeping" = "online",
      healthState: "operational" | "outage" = "operational",
    ) => ({
      ...buildSampleV3Snapshot(),
      generated_at: new Date(tsMs).toISOString(),
      collectedAt: new Date(tsMs).toISOString(),
      health:
        healthState === "operational"
          ? {
              state: "operational",
              headline: "V4 状态中枢运行平稳",
              headline_en: "V3 healthy",
              subheadline: "守恒恒等 60/100 已对齐",
              subheadline_en: "Conserved 60/100 aligned",
              reasons: [],
            }
          : {
              state: "outage",
              headline: "隔离区存在 1 集异常剧集待复核",
              headline_en: "1 episode quarantined",
              subheadline: "请排查隔离队列",
              subheadline_en: "Inspect quarantined queue",
              reasons: ["quarantined_episodes"],
            },
      nodes: [
        {
          node_id: "ws-m5",
          role: "state-hub+reconciler+render-worker",
          status: "online",
          slots: {
            render_ok: true,
            render_total: 3,
            sub_engines: { subtitle_engine: "2.6.0", voice_engine: "2.5.0", stage_engine: "2.5.0" },
          },
        },
        {
          node_id: "ws-4090",
          role: "tts-worker+render-worker",
          status: ws4090Status,
          slots: {
            render_ok: ws4090Status === "online",
            render_total: 2,
            sub_engines: { subtitle_engine: ws4090Ver, voice_engine: "2.5.0", stage_engine: "2.5.0" },
          },
        },
        {
          // Sleeping node with lagging version must never trigger OPL Link push
          node_id: "ws-3090",
          role: "tts-worker+render-worker",
          status: "sleeping",
          slots: {
            render_total: 2,
            sub_engines: { subtitle_engine: "2.5.0", voice_engine: "2.5.0" },
          },
        },
      ],
    });

    // 1) T0: WS-4090 enters online lagging state (subtitle_engine 2.5.0 < 2.6.0)
    await ingestRawAutoCastLiveFloorSnapshot(env, makeFenceSnap(t0, "2.5.0"), t0, target);
    let dm = await getTenantVaultEntry<AutoCastDeadmanState>(env, "115", "autocast:deadman", t0Iso);
    expect(dm?.fenceLaggingSince?.["WS-4090"]).toBe(t0Iso);
    expect(dm?.fenceLaggingSince?.["WS-3090"]).toBeUndefined();

    // 2) T+10m and exact T+15m00s (<=15m): telemetry refreshes keep T0 anchor, deadman stays silent
    await ingestRawAutoCastLiveFloorSnapshot(env, makeFenceSnap(t0 + 10 * 60_000, "2.5.0"), t0 + 10 * 60_000, target);
    await evaluateAutoCastDeadman(env, new Date(t0 + 10 * 60_000).toISOString(), { apnsTransport });
    await ingestRawAutoCastLiveFloorSnapshot(env, makeFenceSnap(t0 + 14 * 60_000, "2.5.0"), t0 + 14 * 60_000, target);
    await evaluateAutoCastDeadman(env, new Date(t0 + 15 * 60_000).toISOString(), { apnsTransport });
    expect(deliveredApns).toHaveLength(0);
    expect(emailSendCalls).toBe(0);

    // 3) T+16m (>15m): deadman pushes 1 HPKE-encrypted OPL Link notification to owner device only (zero email)
    const t16Iso = new Date(t0 + 16 * 60_000).toISOString();
    await evaluateAutoCastDeadman(env, t16Iso, { apnsTransport });
    expect(deliveredApns).toHaveLength(1);
    expect(deliveredApns[0]?.token).toBe("aa".repeat(32));
    expect(emailSendCalls).toBe(0);

    const apnsJson = JSON.parse(deliveredApns[0]!.body) as { opl: { enc: string; ct: string } };
    const openedBytes = await openOplLinkPush(
      decodeBase64Flexible(apnsJson.opl.enc),
      decodeBase64Flexible(apnsJson.opl.ct),
      ownerPriv,
    );
    const wire = JSON.parse(new TextDecoder().decode(openedBytes)) as {
      v: number;
      type: string;
      hostId: string;
      threadId: string;
      title: string;
      body: string;
    };
    expect(wire.v).toBe(1);
    expect(wire.type).toBe("status/alert");
    expect(wire.hostId).toBe("opl-status");
    expect(wire.threadId).toBe("opl-status-autocast-version-fence");
    expect(wire.title).toContain("WS-4090");
    expect(wire.title).toContain("16m");
    expect(wire.title).not.toContain("WS-3090");
    expect(wire.body).toContain("字幕引擎 v2.5.0（需 v2.6.0+）");
    expect(wire.body).toContain("/autocast?view=factory");

    const deliveries = await listAlertDeliveries(db, 10);
    expect(deliveries).toHaveLength(1);
    expect(deliveries[0]?.channel).toBe("opl_link_push");
    expect(deliveries[0]?.serviceId).toBe("autocast-version-fence");
    expect(deliveries[0]?.status).toBe("sent");

    dm = await getTenantVaultEntry<AutoCastDeadmanState>(env, "115", "autocast:deadman", t16Iso);
    expect(dm?.status).toBe("alerting");
    expect(dm?.reason).toBe("version_fence_lagging");
    expect(dm?.fenceNotifiedNodes?.["WS-4090"]?.alertedAt).toBe(t16Iso);

    // 4) T+18m operational V3 ingest + T+22m deadman patrol while still lagging: zero duplicate push & zero spurious recovery email
    await ingestRawAutoCastLiveFloorSnapshot(env, makeFenceSnap(t0 + 18 * 60_000, "2.5.0"), t0 + 18 * 60_000, target);
    await evaluateAutoCastDeadman(env, new Date(t0 + 22 * 60_000).toISOString(), { apnsTransport });
    expect(deliveredApns).toHaveLength(1);
    expect(emailSendCalls).toBe(0);
    dm = await getTenantVaultEntry<AutoCastDeadmanState>(env, "115", "autocast:deadman", new Date(t0 + 22 * 60_000).toISOString());
    expect(dm?.status).toBe("alerting");
    expect(dm?.reason).toBe("version_fence_lagging");

    // 5) T+25m WS-4090 hot-reloads to aligned (2.6.0); WS-3090 stays sleeping -> deadman clears cleanly without email noise
    const t25 = t0 + 25 * 60_000;
    const t25Iso = new Date(t25).toISOString();
    await ingestRawAutoCastLiveFloorSnapshot(env, makeFenceSnap(t25, "2.6.0"), t25, target);
    dm = await getTenantVaultEntry<AutoCastDeadmanState>(env, "115", "autocast:deadman", t25Iso);
    expect(dm?.status).toBe("ok");
    expect(dm?.reason).toBeNull();
    expect(dm?.fenceLaggingSince).toBeUndefined();
    expect(dm?.fenceNotifiedNodes).toBeUndefined();
    expect(emailSendCalls).toBe(0);

    // Sleeping WS-3090 after 35m still triggers zero push
    await ingestRawAutoCastLiveFloorSnapshot(env, makeFenceSnap(t0 + 35 * 60_000, "2.6.0"), t0 + 35 * 60_000, target);
    await evaluateAutoCastDeadman(env, new Date(t0 + 36 * 60_000).toISOString(), { apnsTransport });
    expect(deliveredApns).toHaveLength(1);

    // 6) Re-arming & critical outage escalation: WS-4090 lags again at T+40m -> notifies at T+56m -> escalates to v3_health_outage at T+58m
    await ingestRawAutoCastLiveFloorSnapshot(env, makeFenceSnap(t0 + 40 * 60_000, "2.5.0"), t0 + 40 * 60_000, target);
    await ingestRawAutoCastLiveFloorSnapshot(env, makeFenceSnap(t0 + 52 * 60_000, "2.5.0"), t0 + 52 * 60_000, target);
    await evaluateAutoCastDeadman(env, new Date(t0 + 56 * 60_000).toISOString(), { apnsTransport });
    expect(deliveredApns).toHaveLength(2);

    await ingestRawAutoCastLiveFloorSnapshot(
      env,
      makeFenceSnap(t0 + 57 * 60_000, "2.5.0", "online", "outage"),
      t0 + 57 * 60_000,
      target,
      { skipAlertDispatch: true },
    );
    await evaluateAutoCastDeadman(env, new Date(t0 + 58 * 60_000).toISOString(), { apnsTransport });
    dm = await getTenantVaultEntry<AutoCastDeadmanState>(env, "115", "autocast:deadman", new Date(t0 + 58 * 60_000).toISOString());
    expect(dm?.status).toBe("alerting");
    expect(dm?.reason).toBe("v3_health_outage");
    expect(emailSendCalls).toBe(1);
  });

  it("renders segmented parity progress bar, live-only rate, legend, and account reason hints in Card 2", () => {
    const snap = {
      schema: "opl.autocast.dashboard_snapshot.v3",
      schema_version: "3.1.0",
      generated_at: "2026-12-23T11:00:00Z",
      window_min: 60,
      invariants_ok: true,
      conservation_check: {
        total_active: 1963,
        aligned_count: 1434,
        vault_pending_count: 0,
        live_pending_count: 529,
        quarantined_count: 0,
        blocked_compliance_count: 0,
        sum_partitions: 1963,
        zero_duplicate_active_leases: true,
        ok: true,
      },
      queue_depth: { vault_pending: 0, live_pending: 529, active_leases: 1, quarantined: 0 },
      warmup_status: {
        "clinician-pro": { target_unlock_date: "2026-12-23", daily_cap: 2 },
      },
      accounts: {
        "clinician-pro": {
          account_id: "clinician-pro",
          display_name: "Dr.咩Pro",
          display_name_en: "Dr. Mie Pro",
          total_active: 32,
          aligned_count: 2,
          vault_pending_count: 0,
          live_pending_count: 30,
          quarantined_count: 0,
          blocked_compliance_count: 0,
          warmup_daily_cap: 2,
          conservation_ok: true,
          action_breakdown: { build_audio: 0, build_srt: 0, build_video: 0, build_cover: 0, publish_new: 30, swap_video: 0, swap_cover: 0, republish_deleted: 0 },
        },
        "dr-mie": {
          account_id: "dr-mie",
          display_name: "Dr.咩🐑",
          display_name_en: "Dr. Mie",
          total_active: 1443,
          aligned_count: 1153,
          vault_pending_count: 0,
          live_pending_count: 290,
          quarantined_count: 0,
          blocked_compliance_count: 0,
          conservation_ok: true,
          action_breakdown: { build_audio: 0, build_srt: 0, build_video: 0, build_cover: 0, publish_new: 257, swap_video: 27, swap_cover: 0, republish_deleted: 6 },
        },
        "traveling-anthropologist": {
          account_id: "traveling-anthropologist",
          display_name: "旅行中的人类学家",
          display_name_en: "The Traveling Anthropologist",
          total_active: 488,
          aligned_count: 279,
          vault_pending_count: 0,
          live_pending_count: 209,
          quarantined_count: 0,
          blocked_compliance_count: 0,
          conservation_ok: true,
          action_breakdown: { build_audio: 0, build_srt: 0, build_video: 0, build_cover: 0, publish_new: 208, swap_video: 0, swap_cover: 0, republish_deleted: 1 },
        },
      },
      active_leases: [],
      throughput: { window_min: 60, committed_stages: 0, published_acks: 43, ep_per_hour: 43, by_action: {} },
      quarantined_top: [],
      nodes: [],
    };

    const lf = normalizeV3SnapshotToLiveFloor(snap as never, "2026-12-23T11:00:00Z");
    expect(lf).not.toBeNull();
    if (!lf) return;
    expect(lf.workloads.newProd.breakdown).toEqual({
      aligned: 1434,
      syncing: 34,
      premiereQueued: 495,
      vaultPending: 0,
      blocked: 0,
      livePublished: 1468,
    });
    expect(lf.workloads.newProd.etaLabel).toBe("全库就绪 · 换新 34 · 排期首发 495");
    expect(lf.workloads.newProd.subItems).toContain("Dr.咩Pro：2/32 · 养号排期 30");
    expect(lf.workloads.newProd.subItems).toContain("Dr.咩🐑：1153/1443 · 换 33 / 排期首发 257");
    expect(lf.workloads.newProd.subItemsEn).toContain("Dr. Mie Pro: 2/32 · 30 warmup");
    expect(lf.workloads.newProd.subItemsEn).toContain("Dr. Mie: 1153/1443 · 33 swap / 257 queued");
    for (const line of lf.workloads.newProd.subItemsEn || []) {
      expect(/[\u4e00-\u9fff]/.test(line)).toBe(false);
    }
    expect(/[\u4e00-\u9fff]/.test(lf.workloads.newProd.etaLabelEn || "")).toBe(false);
    expect(/[\u4e00-\u9fff]/.test(lf.workloads.newProd.noteEn || "")).toBe(false);

    const ac = {
      schema: "opl.autocast.view.v1",
      accounts: [],
      series: [],
      metrics: {
        totalEpisodes: 1963,
        sealedEpisodes: 1963,
        publishedEpisodes: 1468,
        verifiedLiveEpisodes: 1434,
        outdatedLiveEpisodes: 34,
        stagedPendingPublishEpisodes: 495,
        localOnlyEpisodes: 0,
      },
      liveFloor: lf,
    } as unknown as AutoCastView;

    setUiLocale("zh-CN");
    const htmlZh = buildAutoCastLiveFloorHtml(ac, {
      viewMode: "factory",
      liveFloorEnabled: true,
    } as never);
    expect(htmlZh).toContain("is-segmented");
    expect(htmlZh).toContain("ac-seg-verified");
    expect(htmlZh).toContain("ac-seg-outdated");
    expect(htmlZh).toContain("ac-seg-premiere");
    expect(htmlZh).toContain("ac-progress-legend");
    expect(htmlZh).toContain("已发对齐 97.7%");
    expect(htmlZh).toContain("排期 495");
    expect(htmlZh).toContain("换新 34");
    expect(htmlZh).toContain("养号排期 30");

    setUiLocale("en");
    const htmlEn = buildAutoCastLiveFloorHtml(ac, {
      viewMode: "factory",
      liveFloorEnabled: true,
    } as never);
    expect(htmlEn).toContain("97.7% live");
    expect(htmlEn).toContain("495 queued");
    expect(htmlEn).toContain("34 swap");
    expect(htmlEn).toContain("30 warmup");
    // Ensure Card 2 English markup itself contains no CJK characters
    const card2Start = htmlEn.indexOf('data-lf-cat="new_prod"');
    const card3Start = htmlEn.indexOf('data-lf-cat="in_place_update"');
    expect(card2Start).toBeGreaterThan(-1);
    expect(card3Start).toBeGreaterThan(card2Start);
    expect(/[\u4e00-\u9fff]/.test(htmlEn.slice(card2Start, card3Start))).toBe(false);
    setUiLocale("zh-CN");
  });


  it("surfaces swap_carousel (701 Dr. Mie historical carousels) across KPI breakdown, account cards, queue filter pills, Stage 8 backlog, and English UI", () => {
    const snap = {
      schema: "opl.autocast.dashboard_snapshot.v3",
      schema_version: "3.1.0",
      generated_at: "2026-12-23T13:15:00Z",
      window_min: 60,
      invariants_ok: true,
      conservation_check: {
        total_active: 3092,
        aligned_count: 1857,
        vault_pending_count: 0,
        live_pending_count: 1235,
        quarantined_count: 0,
        blocked_compliance_count: 0,
        sum_partitions: 3092,
        zero_duplicate_active_leases: true,
        ok: true,
      },
      queue_depth: { vault_pending: 0, live_pending: 1235, active_leases: 1, quarantined: 0 },
      accounts: {
        "clinician-pro": {
          account_id: "clinician-pro",
          display_name: "Dr.咩Pro",
          display_name_en: "Dr. Mie Pro",
          total_active: 32,
          aligned_count: 2,
          vault_pending_count: 0,
          live_pending_count: 30,
          quarantined_count: 0,
          blocked_compliance_count: 0,
          warmup_daily_cap: 2,
          conservation_ok: true,
          action_breakdown: { publish_new: 30, swap_video: 0, swap_cover: 0, swap_carousel: 0, republish_deleted: 0 },
        },
        "dr-mie": {
          account_id: "dr-mie",
          display_name: "Dr.咩🐑",
          display_name_en: "Dr. Mie",
          total_active: 2144,
          aligned_count: 1148,
          vault_pending_count: 0,
          live_pending_count: 996,
          quarantined_count: 0,
          blocked_compliance_count: 0,
          conservation_ok: true,
          action_breakdown: { publish_new: 288, swap_video: 0, swap_cover: 0, swap_carousel: 701, republish_deleted: 7 },
        },
        "traveling-anthropologist": {
          account_id: "traveling-anthropologist",
          display_name: "旅行中的人类学家",
          display_name_en: "The Traveling Anthropologist",
          total_active: 916,
          aligned_count: 707,
          vault_pending_count: 0,
          live_pending_count: 209,
          quarantined_count: 0,
          blocked_compliance_count: 0,
          conservation_ok: true,
          action_breakdown: { publish_new: 208, swap_video: 0, swap_cover: 0, swap_carousel: 0, republish_deleted: 1 },
        },
      },
      pending_items: [
        {
          episode_key: "dr-mie:carousel_s01:01_sample_carousel",
          account_id: "dr-mie",
          series_slug: "carousel_s01",
          series_title: "Dr.咩临床手记图文第 01 辑",
          series_title_en: "Dr. Mie Clinical Carousel Vol. 01",
          episode_slug: "01_sample_carousel",
          title: "临床图文样例 01",
          action_kind: "swap_carousel",
          priority: 10,
          live_state: "live_outdated",
          note_id: "660000000000000000000001",
        },
      ],
      schedules: {
        in_place: [
          {
            wave_id: "dr-mie-carousel-wave",
            account_id: "dr-mie",
            wave_title: "历史图文合规换新（701 篇）",
            wave_title_en: "Historical Carousel Compliance Swap (701 items)",
            total: 701,
            completed: 0,
            ready_on_vault: 701,
            remaining: 701,
            status: "running",
            eta_label: "低优推进中",
            eta_label_en: "Low-priority draining",
          },
        ],
        premiere: [],
      },
      nodes: [
        {
          node_id: "PUB-03",
          role: "publisher",
          status: "online",
          capabilities: ["publish"],
          slots: {
            publish_busy: 1,
            publish_profiles: 3,
            accounts_runtime: {
              "dr-mie": {
                account_id: "dr-mie",
                dispatch_state: "executing:swap_carousel:dr-mie:carousel_s01:01_sample_carousel",
              },
            },
          },
        },
      ],
      active_leases: [],
      throughput: { window_min: 60, committed_stages: 0, published_acks: 38, ep_per_hour: 38, by_action: { swap_carousel: { count: 2, avg_sec: 48 } } },
      quarantined_top: [],
    };

    const lf = normalizeV3SnapshotToLiveFloor(snap as never, "2026-12-23T13:15:00Z");
    expect(lf).not.toBeNull();
    if (!lf) return;
    expect(lf.workloads.newProd.breakdown).toEqual({
      aligned: 1857,
      syncing: 709,
      premiereQueued: 526,
      vaultPending: 0,
      blocked: 0,
      livePublished: 2566,
    });
    expect(lf.workloads.inPlaceUpdate.remaining).toBe(709);
    expect(lf.workloads.inPlaceUpdate.note).toContain("待换图文 701");
    expect(lf.workloads.inPlaceUpdate.noteEn).toContain("Carousel 701");
    expect(lf.workloads.inPlaceUpdate.subItems).toContain("Dr.咩🐑：图文 701 · 重发 7");
    expect(lf.workloads.inPlaceUpdate.subItemsEn).toContain("Dr. Mie: carousel 701 · republish 7");
    expect(lf.inPlaceSchedule?.[0]?.mediaLabel).toBe("图文");
    expect(lf.inPlaceSchedule?.[0]?.mediaLabelEn).toBe("Carousel");
    const pubStage = lf.stages.find((s) => s.id === "publish");
    expect(pubStage?.detail).toContain("换图文 701");
    expect(pubStage?.detailEn).toContain("Carousel 701");
    expect(pubStage?.queuedBreakdown?.some((b) => b.key === "swap_carousel" && b.count === 701)).toBe(true);

    const ac = {
      schema: "opl.autocast.view.v1",
      accounts: [],
      series: [],
      reconciledSeries: [
        {
          seriesId: "carousel_s01",
          displayName: "Dr. Mie Clinical Carousel Vol. 01",
          accountId: "dr-mie",
          accountName: "Dr.咩🐑",
          accountNameEn: "Dr. Mie",
          engineId: "opl-autocast",
          mediaKind: "image_carousel",
          topicDomainId: "medical_carousel",
          topicDomainLabel: "临床手记图文",
          topicDomainLabelEn: "Clinical Carousels",
          styleId: "papercut_theatre",
          editionLabel: "Mobile v3",
          editionLabelEn: "Mobile v3",
          firstPublishedAt: "2024-06-01",
          scheduledPremiereDate: null,
          plannedCount: 701,
          sealedCount: 701,
          liveVerifiedCount: 0,
          liveOutdatedCount: 1,
          stagedPendingCount: 0,
          localOnlyCount: 0,
          papercutLiveCount: 1,
          graduated: false,
          views: 0,
          collects: 0,
          likes: 0,
          riseFans: 0,
          episodes: [
            {
              episodeId: "01_sample_carousel",
              number: 1,
              title: "Clinical Carousel Sample 01",
              episodeDir: "01_sample_carousel",
              stage: "live_outdated",
              localStyleId: "papercut_theatre",
              liveStyleId: "papercut_theatre",
              tier: "papercut_60s",
              noteId: "660000000000000000000001",
              localVideoSha12: "abcdef123456",
              liveVideoSha12: null,
              shaAligned: false,
              qaScore50: 50,
            },
          ],
        },
      ],
      metrics: {
        totalEpisodes: 3092,
        sealedEpisodes: 3092,
        publishedEpisodes: 2566,
        verifiedLiveEpisodes: 1857,
        outdatedLiveEpisodes: 709,
        stagedPendingPublishEpisodes: 526,
        localOnlyEpisodes: 0,
      },
      liveFloor: lf,
    } as unknown as AutoCastView;

    setUiLocale("zh-CN");
    const htmlZh = buildAutoCastLiveFloorHtml(ac, { viewMode: "factory", liveFloorEnabled: true } as never);
    expect(htmlZh).toContain("换图文 701");
    expect(htmlZh).toContain("原位换图文 (1)");
    expect(htmlZh).toContain("换图文中");

    setUiLocale("en");
    const htmlEn = buildAutoCastLiveFloorHtml(ac, { viewMode: "factory", liveFloorEnabled: true } as never);
    expect(htmlEn).toContain("Carousel 701");
    expect(htmlEn).toContain("Carousel Swap (1)");
    expect(htmlEn).toContain("Swapping Carousel");
    setUiLocale("zh-CN");
  });

  it("deduplicates PUB-03 leases without hardcoded Publish Station series titles, filters parked backoff leases, and suppresses cold-start 1/h pace", () => {
    const base = buildSampleV3Snapshot();
    const hbIso = "2026-12-23T14:50:00Z";
    const activeExpIso = "2026-12-23T15:00:00Z"; // 600s active publish TTL
    const parkedExpIso = "2026-12-23T15:50:00Z"; // 3600s parked backoff TTL
    const baseNodes = Array.isArray(base.nodes) ? (base.nodes as Array<Record<string, unknown>>) : [];
    const baseTp = (base.throughput || {}) as Record<string, unknown>;
    const snap = {
      ...base,
      nodes: [
        ...baseNodes.filter((n) => String(n.node_id).toUpperCase() !== "PUB-03"),
        {
          node_id: "pub-03",
          role: "publisher+render-worker",
          status: "online" as const,
          last_seen_at: hbIso,
          slots: {
            publish_profiles: 3,
            active_tasks: [
              {
                account_id: "acct-alpha",
                series_id: "carousel_s01",
                episode_title: "Breath Test Part 1",
                action_kind: "swap_carousel",
                busy: true,
                started_at: hbIso,
              },
              {
                account_id: "acct-beta",
                episode_title: "Field Notes Vol. 2 / Bronze Vessel Study",
                action_kind: "swap_carousel",
                busy: true,
                started_at: hbIso,
              },
            ],
          },
        },
      ],
      active_leases: [
        {
          lease_id: "lease-pub-active",
          episode_key: "acct-alpha:carousel_s01:01_breath",
          account_id: "acct-alpha",
          series_id: "carousel_s01",
          series_display_name: "Clinical Notes Vol. 01",
          title: "Breath Test Part 1",
          action_kind: "swap_carousel",
          worker_node: "PUB-03",
          live_state: "published",
          note_id: "660000000000000000000010",
          claimed_at: hbIso,
          heartbeat_at: hbIso,
          expires_at: activeExpIso,
        },
        {
          lease_id: "lease-pub-parked",
          episode_key: "acct-alpha:carousel_s01:02_parked",
          account_id: "acct-alpha",
          series_id: "carousel_s01",
          series_display_name: "Clinical Notes Vol. 01",
          title: "Parked Retry Episode",
          action_kind: "swap_carousel",
          worker_node: "PUB-03",
          live_state: "published",
          note_id: "660000000000000000000011",
          claimed_at: hbIso,
          heartbeat_at: hbIso,
          expires_at: parkedExpIso,
        },
      ],
      throughput: {
        ...baseTp,
        window_min: 60,
        published_acks: 1,
        live_publish: {
          real_acks_15m: 1,
          real_acks_60m: 1,
          burst_acks_60m: 0,
          rate_per_hour: 1.0,
          median_sec_per_item: null,
          is_actively_syncing: true,
          last_ack_at: hbIso,
          last_ack_age_sec: 20,
          last_ack_title: "Breath Test Part 1",
          eta_hours: 701.0,
          synced_count: 100,
          total_count: 801,
          pending_count: 701,
        },
      },
    };

    const lf = normalizeV3SnapshotToLiveFloor(snap as never, hbIso);
    expect(lf).not.toBeNull();
    if (!lf) return;
    const running = lf.activeEpisodes.filter((ep) => ep.status === "running");
    expect(running.some((ep) => ep.seriesTitle === "发布工位" || ep.seriesTitleEn === "Publish Station")).toBe(false);
    expect(running.some((ep) => ep.episodeTitle.includes("Parked Retry Episode"))).toBe(false);

    const alphaRows = running.filter((ep) => ep.accountId === "acct-alpha");
    expect(alphaRows).toHaveLength(1);
    expect(alphaRows[0]?.seriesTitle).toBe("Clinical Notes Vol. 01");
    expect(alphaRows[0]?.episodeTitle).toBe("Breath Test Part 1");

    const betaRows = running.filter((ep) => ep.accountId === "acct-beta");
    expect(betaRows).toHaveLength(1);
    expect(betaRows[0]?.seriesTitle).toBe("Field Notes Vol. 2");
    expect(betaRows[0]?.episodeTitle).toBe("Bronze Vessel Study");

    const pubStage = lf.stages.find((s) => s.id === "publish");
    expect(pubStage?.ratePerHour).toBeNull();
    expect(pubStage?.etaLabel).toBeNull();
  });

  it("renders separated active-burst sealed episodes/h and stages/h without borrowing publish_acks when compute is idle", () => {
    const base = buildSampleV3Snapshot();
    const baseTp = (base.throughput || {}) as Record<string, unknown>;
    const hbIso = "2026-12-23T23:00:00Z";

    const activeBurstSnap = {
      ...base,
      throughput: {
        ...baseTp,
        window_min: 60,
        committed_stages: 27,
        published_acks: 45,
        ep_per_hour: 108,
        sealed_ep_per_hour: 108,
        stages_per_hour: 324,
        active_burst_min: 5.0,
      },
    };
    const lfBurst = normalizeV3SnapshotToLiveFloor(activeBurstSnap as never, hbIso);
    expect(lfBurst).not.toBeNull();
    if (!lfBurst) return;
    expect(lfBurst.workloads.remake.etaLabel).toBe("成片 108 集/时 · 工序 324 次/时");
    expect(lfBurst.workloads.remake.etaLabelEn).toBe("108 ep/h · 324 stages/h");

    const acBurst = {
      schema: "opl.autocast.view.v1",
      accounts: [],
      series: [],
      reconciledSeries: [],
      metrics: {
        totalEpisodes: 100,
        sealedEpisodes: 85,
        publishedEpisodes: 60,
        verifiedLiveEpisodes: 60,
        outdatedLiveEpisodes: 0,
        stagedPendingPublishEpisodes: 25,
        localOnlyEpisodes: 0,
      },
      liveFloor: lfBurst,
    } as unknown as AutoCastView;
    setUiLocale("zh-CN");
    const htmlZh = buildAutoCastLiveFloorHtml(acBurst, { viewMode: "factory", liveFloorEnabled: true } as never);
    expect(htmlZh).toContain("成片 108 集/时 · 工序 324 次/时（活跃 5m 落盘 27 · 回执 45）");
    setUiLocale("en");
    const htmlEn = buildAutoCastLiveFloorHtml(acBurst, { viewMode: "factory", liveFloorEnabled: true } as never);
    expect(htmlEn).toContain("Sealed 108 ep/h · Stages 324/h (active 5m: 27 commits · 45 acks)");
    setUiLocale("zh-CN");

    const idleComputeSnap = {
      ...base,
      active_leases: [],
      nodes: [],
      throughput: {
        ...baseTp,
        window_min: 60,
        committed_stages: 0,
        published_acks: 45,
        ep_per_hour: 0,
        sealed_ep_per_hour: null,
        stages_per_hour: null,
        active_burst_min: null,
      },
    };
    const lfIdle = normalizeV3SnapshotToLiveFloor(idleComputeSnap as never, hbIso);
    expect(lfIdle?.workloads.remake.etaLabel).toBe("成片 0 集/时 · 工序 0 次/时");
    expect(lfIdle?.workloads.remake.etaLabelEn).toBe("0 ep/h · 0 stages/h");
  });

  it("checks off Cover and Publish steps on recent_sealed items and renders multi-edition + stage-specific build pills", () => {
    const base = buildSampleV3Snapshot() as unknown as import("../src/types.ts").AutoCastV3DashboardSnapshot;
    const baseAccounts = base.accounts || {};
    const snap = {
      ...base,
      accounts: {
        ...baseAccounts,
        "dr-mie": {
          ...(baseAccounts["dr-mie"] || {}),
          account_id: "dr-mie",
          conservation_ok: true,
          total_active: 1443,
          aligned_count: 1280,
          vault_pending_count: 93,
          live_pending_count: 70,
          action_breakdown: {
            build_audio: 93,
            build_srt: 0,
            build_video: 0,
            build_cover: 0,
            swap_video: 2,
            publish_new: 68,
          },
        },
      },
      recent_sealed: [
        {
          event_id: 901,
          episode_key: "traveling-anthropologist:senses_s01:01_ice_trade",
          account_id: "traveling-anthropologist",
          series_id: "senses_s01",
          series_display_name: "感官与黑夜的人类学",
          title: "用帆船把北美冬天的冰块卖到赤道印度",
          action_kind: "build_video",
          event_type: "committed",
          worker_node: "PUB-03",
          duration_ms: 119400,
          qa_score: 50.0,
          note_id: "6b26e77e000000002903ed21",
          live_state: "published",
          cover_fresh: true,
          next_action: "aligned",
          created_at: "2026-12-23T20:00:00Z",
        },
        {
          event_id: 902,
          episode_key: "dr-mie:hypertension:07_keep_the_medicine",
          account_id: "dr-mie",
          series_id: "hypertension",
          series_display_name: "高血压临床剧场",
          title: "血压正常了能停药吗",
          action_kind: "build_video",
          event_type: "committed",
          worker_node: "WS-M4MAX",
          duration_ms: 88400,
          qa_score: 50.0,
          note_id: "6b216c51000000000b03afb1",
          live_state: "published",
          cover_fresh: true,
          next_action: "swap_video",
          created_at: "2026-12-23T21:00:00Z",
        },
      ],
      edition_telemetry: {
        schema: "opl.production_edition_telemetry.v1",
        generatedAt: "2026-12-23T21:05:00Z",
        targetEdition: "2.4",
        headTargetEdition: "2.7",
        headTargetEditionCode: "Std 2.7",
        totalAnimations: 1443,
        vaultAtTargetCount: 1443,
        vaultBelowTargetCount: 0,
        vaultAtHeadCount: 1280,
        vaultBelowHeadCount: 163,
        accounts: {
          "dr-mie": {
            targetEdition: "2.4",
            headTargetEdition: "2.7",
            headTargetEditionCode: "Std 2.7",
            totalAnimations: 1443,
            vaultAtTargetCount: 1443,
            vaultBelowTargetCount: 0,
            vaultAtTargetPct: 100,
            vaultAtHeadCount: 1280,
            vaultBelowHeadCount: 163,
            vaultByEdition: { "2.7": 1280, "2.6": 163 },
          },
        },
      },
    };
    const lf = normalizeV3SnapshotToLiveFloor(snap as never, "2026-12-23T21:05:00Z")!;
    const finished = lf.activeEpisodes.filter((e) => e.status === "sealed");
    const alignedEp = finished.find((e) => e.key === "ev:901")!;
    const swapPendingEp = finished.find((e) => e.key === "ev:902")!;
    expect(alignedEp.stageIndex).toBe(8);
    expect(swapPendingEp.stageIndex).toBe(7);

    setUiLocale("zh-CN");
    const htmlZh = buildAutoCastLiveFloorHtml(
      {
        ownerEmail: "owner@example.com",
        overallState: "operational",
        headline: "ok",
        subheadline: "ok",
        staleRunningMinutes: 20,
        prodSyncMinutes: null,
        pubSyncMinutes: null,
        liveFloorSyncSeconds: 2,
        production: null,
        publish: null,
        liveFloor: { ...lf, receivedAt: "2026-12-23T21:05:00Z" },
        funnel: {
          totalSeries: 1,
          plannedEpisodes: 1443,
          sealedEpisodes: 1443,
          liveTotalEpisodes: 1350,
          liveAlignedEpisodes: 1280,
          liveOutdatedEpisodes: 70,
          stagedPendingPublishEpisodes: 0,
          localOnlyEpisodes: 93,
          papercutSealedEpisodes: 1443,
          papercutLiveEpisodes: 1350,
          graduatedSeriesCount: 1,
        },
        reconciledSeries: [],
        upgradeCandidates: [],
        history: [],
        deadman: { status: "ok", reason: null, alertSince: null, lastAlertAt: null, lastRecoveryAt: null, recentEvents: [] },
      },
      { viewMode: "factory", liveFloorEnabled: true } as never,
    );
    expect(htmlZh).toContain("✓封面");
    expect(htmlZh).toContain("✓发布");
    expect(htmlZh).toContain("Std 2.7 1280/1443");
    expect(htmlZh).toContain("Std 2.6 163");
    expect(htmlZh).toContain("待配音 93");
    expect(htmlZh).not.toContain("库待算");
  });

  it("renders quarantine_repair Auto-Repair Station card, stage escalation, and zero-CJK English parity", () => {
    const base = buildSampleV3Snapshot();
    const snap = {
      ...base,
      quarantine_repair: {
        enabled: true,
        status: "standby",
        in_flight: false,
        last_poll_at: "2026-12-23T23:40:00Z",
        last_repair_at: "2026-12-23T23:39:10Z",
        quarantined_active: 0,
        queued_count: 0,
        cooldown_retry_count: 0,
        exhausted_count: 0,
        repaired_total: 3,
        repaired_l1_total: 2,
        repaired_l2_total: 1,
        failed_total: 0,
        max_attempts_per_digest: 2,
        cooldown_sec: 300,
        recent_events: [
          {
            at: "2026-12-23T23:39:10Z",
            episode_key: "acct-alpha:sleep_s01:03_biphasic_sleep",
            account_id: "acct-alpha",
            account_display_name: "科普主号",
            account_display_name_en: "Science Alpha",
            series_id: "sleep_s01",
            series_display_name: "睡眠演化学",
            item_id: "03_biphasic_sleep",
            title: "古人真的睡两觉吗",
            stage: "srt",
            retry_stage: "audio",
            category: "narration_guard",
            tier: "L2_gemini_agent",
            status: "repaired",
            ok: true,
            attempts: 1,
            changed_files: ["narration.json"],
            summary: "L2 Gemini 修复错别字与断句并通过门禁复验（升级 srt -> audio）",
            summary_en: "L2 Gemini repaired narration.json and passed guardrails (escalated srt -> audio)",
          },
          {
            at: "2026-12-23T23:35:00Z",
            episode_key: "acct-pro:cardio_s02:07_pulse_pressure",
            account_id: "acct-pro",
            account_display_name: "临床专业号",
            account_display_name_en: "Clinical Pro",
            series_id: "cardio_s02",
            series_display_name: "心血管剧场",
            item_id: "07_pulse_pressure",
            title: "脉压差偏大意味着什么",
            stage: "audio",
            retry_stage: "audio",
            category: "narration_guard",
            tier: "L1_deterministic",
            status: "repaired",
            ok: true,
            attempts: 1,
            changed_files: ["narration.json"],
            summary: "L1 确定性重切跨行断词并通过门禁复验",
            summary_en: "L1 deterministic repaired narration.json and passed guardrails",
          },
        ],
      },
    };

    const lf = normalizeV3SnapshotToLiveFloor(snap as never, "2026-12-23T23:40:05Z")!;
    expect(lf.guardian.totalAutoHeals).toBe(3);
    expect(lf.guardian.lastHealSummary).toContain("自动修复已自愈 3 集");
    expect(lf.guardian.lastHealSummaryEn).toContain("Auto-healed 3");

    const acView: AutoCastView = {
      ownerEmail: "owner@example.com",
      overallState: "operational",
      headline: "ok",
      subheadline: "ok",
      staleRunningMinutes: 20,
      prodSyncMinutes: null,
      pubSyncMinutes: null,
      liveFloorSyncSeconds: 5,
      production: null,
      publish: null,
      liveFloor: { ...lf, receivedAt: "2026-12-23T23:40:05Z" },
      funnel: {
        totalSeries: 2,
        plannedEpisodes: 100,
        sealedEpisodes: 85,
        liveTotalEpisodes: 78,
        liveAlignedEpisodes: 60,
        liveOutdatedEpisodes: 18,
        stagedPendingPublishEpisodes: 7,
        localOnlyEpisodes: 15,
        papercutSealedEpisodes: 85,
        papercutLiveEpisodes: 78,
        graduatedSeriesCount: 1,
      },
      reconciledSeries: [],
      upgradeCandidates: [],
      history: [],
      deadman: { status: "ok", reason: null, alertSince: null, lastAlertAt: null, lastRecoveryAt: null, recentEvents: [] },
    };

    setUiLocale("zh-CN");
    const htmlZh = buildAutoCastLiveFloorHtml(acView, { viewMode: "factory", liveFloorEnabled: true } as never);
    expect(htmlZh).toContain('id="ac-lf-card-quarantine_repair"');
    expect(htmlZh).toContain("自动修复工位（L1 规则引擎 + L2 多模型自愈）");
    expect(htmlZh).toContain("自动修复 · 已自愈 3 集 (L1 2 / L2 1)");
    expect(htmlZh).toContain("L2 智能体自愈");
    expect(htmlZh).toContain("L1 规则直修");
    expect(htmlZh).toContain("字幕时间轴对齐 → AI 配音合成");
    expect(htmlZh).toContain("古人真的睡两觉吗");
    expect(htmlZh).toContain("已自愈重排 ✓");

    setUiLocale("en");
    const htmlEn = buildAutoCastLiveFloorHtml(acView, { viewMode: "factory", liveFloorEnabled: true } as never);
    expect(htmlEn).toContain('id="ac-lf-card-quarantine_repair"');
    expect(htmlEn).toContain("Auto-Repair Station (L1 Rules + L2 Multi-Agent)");
    expect(htmlEn).toContain("Auto-Repair · 3 healed (L1 2 / L2 1)");
    expect(htmlEn).toContain("Ep 03 · biphasic sleep");
    expect(htmlEn).toContain("Subtitle Alignment → AI Voiceover");
    expect(htmlEn).toContain("Healed &amp; Requeued ✓");
    expect(htmlEn).not.toMatch(/[\u4e00-\u9fff]/);
    setUiLocale("zh-CN");
  });

  it("aggregates multi-pass quarantine_repair events per episode, reconciles stale cooldown against live quarantine=0, and filters work orders", () => {
    const base = buildSampleV3Snapshot();
    const snap = {
      ...base,
      queue_depth: {
        vault_pending: 5,
        live_pending: 2,
        active_leases: 1,
        quarantined: 1,
      },
      quarantined_top: [
        {
          episode_key: "acct-alpha:rail_s01:02_private_rail_tod",
          owner_account_id: "acct-alpha",
          stage: "srt",
          fail_count: 2,
          last_error_code: "subtitle_cue_drift",
          updated_at: "2026-12-24T08:40:00Z",
        },
      ],
      quarantine_repair: {
        enabled: true,
        status: "queued",
        in_flight: false,
        last_poll_at: "2026-12-24T08:41:00Z",
        last_repair_at: "2026-12-24T08:37:00Z",
        quarantined_active: 1,
        queued_count: 0,
        cooldown_retry_count: 1,
        exhausted_count: 0,
        repaired_total: 4,
        repaired_l1_total: 1,
        repaired_l2_total: 3,
        failed_total: 2,
        max_attempts_per_digest: 2,
        cooldown_sec: 300,
        recent_events: [
          {
            at: "2026-12-24T08:37:00Z",
            episode_key: "acct-alpha:urban_s02:01_typhoon_window",
            account_id: "acct-alpha",
            account_display_name: "旅行中的人类学家",
            account_display_name_en: "Traveling Anthropologist",
            series_id: "urban_s02",
            series_display_name: "看不见的城市底盘 II",
            item_id: "01_typhoon_window",
            title: "台风天往玻璃窗贴米字胶带到底有没有用",
            stage: "cover",
            retry_stage: "cover",
            category: "subtitle_typography",
            tier: "L2_gemini_agent",
            status: "failed_retry_later",
            ok: false,
            attempts: 1,
            changed_files: [],
            summary: "agent_made_no_file_changes",
            summary_en: "agent_made_no_file_changes",
          },
          {
            at: "2026-12-24T07:37:00Z",
            episode_key: "acct-alpha:urban_s02:01_typhoon_window",
            account_id: "acct-alpha",
            series_id: "urban_s02",
            series_display_name: "看不见的城市底盘 II",
            item_id: "01_typhoon_window",
            title: "台风天往玻璃窗贴米字胶带到底有没有用",
            stage: "srt",
            retry_stage: "srt",
            category: "visual_qa_or_composition",
            tier: "L2_gemini_agent",
            status: "repaired",
            ok: true,
            attempts: 1,
            changed_files: ["captions.json", "subtitles.srt"],
            agent_cli: "dsh",
            agent_model: "deepseek-flash",
            agent_effort: "high",
            summary_en: "L2 (dsh:deepseek-flash@high) repaired captions.json, subtitles.srt and passed verification",
          },
          {
            at: "2026-12-24T06:57:00Z",
            episode_key: "acct-alpha:urban_s02:01_typhoon_window",
            account_id: "acct-alpha",
            series_id: "urban_s02",
            series_display_name: "看不见的城市底盘 II",
            item_id: "01_typhoon_window",
            title: "台风天往玻璃窗贴米字胶带到底有没有用",
            stage: "cover",
            retry_stage: "audio",
            category: "deterministic",
            tier: "L2_gemini_agent",
            status: "repaired",
            ok: true,
            attempts: 1,
            changed_files: ["urban_s02.season.json"],
            summary_en: "L2 (deepseek-flash) repaired urban_s02.season.json and passed guardrails (escalated cover -> audio)",
          },
          {
            at: "2026-12-24T08:39:00Z",
            episode_key: "acct-alpha:rail_s01:02_private_rail_tod",
            account_id: "acct-alpha",
            account_display_name: "旅行中的人类学家",
            account_display_name_en: "Traveling Anthropologist",
            series_id: "rail_s01",
            series_display_name: "铁轨与时间",
            item_id: "02_private_rail_tod",
            title: "东京涩谷与大阪梅田是怎么被火车公司养出来的",
            stage: "srt",
            retry_stage: "srt",
            category: "subtitle_typography",
            tier: "L2_gemini_agent",
            status: "failed_retry_later",
            ok: false,
            attempts: 1,
            changed_files: [],
            agent_cli: "codex",
            agent_model: "gpt-6.3-astra",
            agent_effort: "high",
            still_quarantined: true,
            summary_en: "agent_made_no_file_changes",
          },
        ],
      },
    };

    const lf = normalizeV3SnapshotToLiveFloor(snap as never, "2026-12-24T08:41:05Z")!;
    const acView: AutoCastView = {
      ownerEmail: "owner@example.com",
      overallState: "operational",
      headline: "ok",
      subheadline: "ok",
      staleRunningMinutes: 20,
      prodSyncMinutes: null,
      pubSyncMinutes: null,
      liveFloorSyncSeconds: 5,
      production: null,
      publish: null,
      liveFloor: { ...lf, receivedAt: "2026-12-24T08:41:05Z" },
      funnel: {
        totalSeries: 2,
        plannedEpisodes: 100,
        sealedEpisodes: 85,
        liveTotalEpisodes: 78,
        liveAlignedEpisodes: 60,
        liveOutdatedEpisodes: 18,
        stagedPendingPublishEpisodes: 7,
        localOnlyEpisodes: 15,
        papercutSealedEpisodes: 85,
        papercutLiveEpisodes: 78,
        graduatedSeriesCount: 1,
      },
      reconciledSeries: [],
      upgradeCandidates: [],
      history: [],
      deadman: { status: "ok", reason: null, alertSince: null, lastAlertAt: null, lastRecoveryAt: null, recentEvents: [] },
    };

    setUiLocale("zh-CN");
    const htmlAll = buildAutoCastLiveFloorHtml(acView, { viewMode: "factory", liveFloorEnabled: true } as never);
    // 4 raw events across 2 episodes collapse into exactly 2 work-order cards
    expect((htmlAll.match(/class="ac-lf-qrepair-card /g) || []).length).toBe(2);
    // Raw developer token agent_made_no_file_changes never leaks onto the card surface
    expect(htmlAll).not.toContain("agent_made_no_file_changes");
    // Episode 1 (no longer in quarantined_top) reconciles to Verified & Cleared instead of stale Cooldown Retry
    expect(htmlAll).toContain("已复验放行 ✓");
    expect(htmlAll).toContain("DeepSeek · dsh:deepseek-flash@high");
    expect(htmlAll).toContain("3 次处理流水");
    // Episode 2 (actively quarantined) shows Cooldown Retry and sorts BEFORE Episode 1
    expect(htmlAll).toContain("冷却待重试");
    expect(htmlAll.indexOf("东京涩谷与大阪梅田是怎么被火车公司养出来的")).toBeLessThan(
      htmlAll.indexOf("台风天往玻璃窗贴米字胶带到底有没有用"),
    );

    const htmlActiveOnly = buildAutoCastLiveFloorHtml(
      acView,
      { viewMode: "factory", liveFloorEnabled: true, liveRepairFilter: "active" } as never,
    );
    expect((htmlActiveOnly.match(/class="ac-lf-qrepair-card /g) || []).length).toBe(1);
    expect(htmlActiveOnly).toContain("东京涩谷与大阪梅田是怎么被火车公司养出来的");
    expect(htmlActiveOnly).not.toContain("台风天往玻璃窗贴米字胶带到底有没有用");

    setUiLocale("en");
    const htmlEn = buildAutoCastLiveFloorHtml(acView, { viewMode: "factory", liveFloorEnabled: true } as never);
    expect(htmlEn).toContain("Verified &amp; Cleared ✓");
    expect(htmlEn).toContain("Cooldown Retry");
    expect(htmlEn).toContain("Codex · codex:gpt-6.3-astra@high");
    expect(htmlEn).not.toContain("agent_made_no_file_changes");
    expect(htmlEn).not.toMatch(/[\u4e00-\u9fff]/);
    setUiLocale("zh-CN");
  });

  it("evaluates dynamic SemVer head pills (including 2.10 > 2.7), dynamic node is-head chips, and multi-account differentiated fence floors", () => {
    const raw = buildSampleV3Snapshot();
    raw.edition_telemetry = {
      schema: "opl.production_edition_telemetry.v1",
      generatedAt: "2026-12-24T01:00:00Z",
      targetEdition: "2.4",
      targetEditionCode: "Std 2.4",
      headTargetEdition: "2.10",
      headTargetEditionCode: "Std 2.10",
      totalAnimations: 100,
      vaultAtTargetCount: 100,
      vaultBelowTargetCount: 0,
      vaultAtHeadCount: 40,
      vaultBelowHeadCount: 60,
      vaultAtHeadPct: 40,
      vaultByEdition: { "2.10": 40, "2.7": 45, "2.6": 15 },
      subEngineUpgradePlanCounts: { no_op: 40, revoice_and_render: 60 },
      subEngines: {
        subtitle_engine: {
          engineId: "subtitle_engine",
          latestSemver: "2.7.0",
          requiredFloorSemver: "2.6.0",
          totalCount: 100,
          readyCount: 85,
          laggingCount: 15,
          readyPct: 85,
          bySemver: { "2.7.0": 85, "2.6.0": 15 },
        },
        stage_engine: {
          engineId: "stage_engine",
          latestSemver: "2.7.0",
          requiredFloorSemver: "2.5.0",
          totalCount: 100,
          readyCount: 40,
          laggingCount: 60,
          readyPct: 40,
          bySemver: { "2.7.0": 40, "2.5.0": 60 },
        },
        asset_engine: {
          engineId: "asset_engine",
          latestSemver: "2.1.0",
          requiredFloorSemver: "1.4.0",
          totalCount: 100,
          readyCount: 100,
          laggingCount: 0,
          readyPct: 100,
          bySemver: { "2.1.0": 70, "1.4.0": 30 },
        },
      },
      accounts: {
        "acct-alpha": {
          targetEdition: "2.4",
          headTargetEdition: "2.7",
          headTargetEditionCode: "Std 2.7",
          totalAnimations: 70,
          vaultAtTargetCount: 70,
          vaultBelowTargetCount: 0,
          vaultAtTargetPct: 100,
          vaultAtHeadCount: 55,
          vaultBelowHeadCount: 15,
          vaultByEdition: { "2.7": 55, "2.6": 15 },
          subEngines: {
            asset_engine: {
              engineId: "asset_engine",
              latestSemver: "1.4.0",
              totalCount: 70,
              readyCount: 70,
              laggingCount: 0,
              readyPct: 100,
              bySemver: { "1.4.0": 70 },
            },
          },
        },
        "acct-pro": {
          targetEdition: "2.4",
          headTargetEdition: "2.10",
          headTargetEditionCode: "Std 2.10",
          totalAnimations: 30,
          vaultAtTargetCount: 30,
          vaultBelowTargetCount: 0,
          vaultAtTargetPct: 100,
          vaultAtHeadCount: 30,
          vaultBelowHeadCount: 0,
          vaultByEdition: { "2.10": 30 },
          subEngines: {
            asset_engine: {
              engineId: "asset_engine",
              latestSemver: "2.1.0",
              totalCount: 30,
              readyCount: 30,
              laggingCount: 0,
              readyPct: 100,
              bySemver: { "2.1.0": 30 },
            },
          },
        },
      },
    };
    raw.nodes = [
      {
        node_id: "WS-3090",
        role: "tts-worker+render-worker",
        status: "online",
        slots: {
          render_ok: true,
          render_total: 2,
          hot_reload_protocol: "manifest_pgid_respawn_v1",
          sub_engines: {
            subtitle_engine: "2.6.0",
            stage_engine: "2.7.0",
            voice_engine: "2.5.0",
            qa_engine: "2.5.0",
            package_engine: "2.5.0",
            asset_engine: "1.4.0",
            "asset_engine:acct-pro": "2.1.0",
          },
        },
      },
      {
        node_id: "WS-4090",
        role: "tts-worker+render-worker",
        status: "online",
        slots: {
          render_ok: true,
          render_total: 2,
          sub_engines: {
            subtitle_engine: "2.7.0",
            stage_engine: "2.7.0",
            voice_engine: "2.5.0",
            qa_engine: "2.5.0",
            package_engine: "2.5.0",
            asset_engine: "1.4.0",
            "asset_engine:acct-pro": "2.0.0",
          },
        },
      },
    ];

    const norm = normalizeV3SnapshotToLiveFloor(raw, "2026-12-24T01:00:05Z")!;
    const n3090 = norm.nodes.find((n) => n.nodeId === "WS-3090")!;
    const n4090 = norm.nodes.find((n) => n.nodeId === "WS-4090")!;
    expect(n3090.versionFenceState).toBe("aligned");
    expect(n3090.laggingSubEngines).toEqual([]);
    expect(n4090.versionFenceState).toBe("lagging");
    expect(n4090.laggingSubEngines).toEqual(["asset_engine:acct-pro:2.0.0<2.1.0"]);

    const view = { liveFloor: norm, reconciledSeries: [] } as unknown as AutoCastView;
    setUiLocale("zh-CN");
    const htmlZh = buildAutoCastLiveFloorHtml(view, {
      filter: "delivered",
      search: "",
      selectedEpisodeKey: null,
      showPendingQueues: false,
      notice: "",
      viewMode: "factory",
    });
    expect(htmlZh).toContain('is-edition-head tabular">Std 2.10: 40<');
    expect(htmlZh).toContain('is-edition tabular">Std 2.7: 45<');
    expect(htmlZh).toContain('is-edition tabular">Std 2.6: 15<');
    expect(htmlZh).toContain('ac-lf-node-se-chip is-head mono tabular" data-node-se="stage_engine">舞台 v2.7.0<');
    expect(htmlZh).toContain('ac-lf-node-se-chip  mono tabular" data-node-se="subtitle_engine">字幕 v2.6.0<');
    expect(htmlZh).toContain("素材引擎 [acct-pro] v2.0.0（需 v2.1.0+）");

    setUiLocale("en");
    const htmlEn = buildAutoCastLiveFloorHtml(view, {
      filter: "delivered",
      search: "",
      selectedEpisodeKey: null,
      showPendingQueues: false,
      notice: "",
      viewMode: "factory",
    });
    expect(htmlEn).toContain("Asset [acct-pro] v2.0.0 (requires v2.1.0+)");
    expect(htmlEn).not.toMatch(/[\u4e00-\u9fff]/);
    setUiLocale("zh-CN");
  });

  it("surfaces quarantined episodes honestly on Card 1 when vault_pending_count is 0 instead of false All Ready", () => {
    const raw = buildSampleV3Snapshot();
    raw.conservation_check = {
      total_active: 100,
      aligned_count: 70,
      vault_pending_count: 0,
      live_pending_count: 27,
      quarantined_count: 3,
      blocked_compliance_count: 0,
      sum_partitions: 100,
      zero_duplicate_active_leases: true,
      ok: true,
    };
    raw.queue_depth = {
      vault_pending: 0,
      live_pending: 27,
      active_leases: 0,
      quarantined: 3,
    };
    raw.accounts = {
      "acct-alpha": {
        account_id: "acct-alpha",
        display_name: "频道甲",
        display_name_en: "Channel Alpha",
        total_active: 68,
        aligned_count: 50,
        vault_pending_count: 0,
        live_pending_count: 18,
        quarantined_count: 0,
        blocked_compliance_count: 0,
        conservation_ok: true,
        action_breakdown: { none: 50, swap_video: 18 },
      },
      "acct-beta": {
        account_id: "acct-beta",
        display_name: "频道乙",
        display_name_en: "Channel Beta",
        total_active: 32,
        aligned_count: 20,
        vault_pending_count: 0,
        live_pending_count: 9,
        quarantined_count: 3,
        blocked_compliance_count: 0,
        conservation_ok: true,
        action_breakdown: { none: 20, swap_video: 9 },
      },
    };
    raw.active_leases = [];
    raw.quarantine_repair = {
      enabled: true,
      status: "running",
      in_flight: true,
      quarantined_active: 3,
      queued_count: 2,
      cooldown_retry_count: 1,
      exhausted_count: 0,
      repaired_total: 12,
    };

    const norm = normalizeV3SnapshotToLiveFloor(raw, "2026-12-24T08:40:00Z")!;
    expect(norm.workloads.remake.completed).toBe(97);
    expect(norm.workloads.remake.remaining).toBe(0);
    expect(norm.workloads.remake.quarantined).toBe(3);
    expect(norm.workloads.remake.quarantineAutoHealing).toBe(true);
    expect(norm.workloads.remake.etaLabel).toContain("隔离自愈中 3 集");
    expect(norm.workloads.remake.subItems).toContain("频道甲：68 / 68 ✓");
    expect(norm.workloads.remake.subItems).toContain("频道乙：29 / 32（隔离 3）");

    const view = { liveFloor: norm, reconciledSeries: [] } as unknown as AutoCastView;
    setUiLocale("zh-CN");
    const htmlZh = buildAutoCastLiveFloorHtml(view, {
      filter: "delivered",
      search: "",
      selectedEpisodeKey: null,
      showPendingQueues: false,
      notice: "",
      viewMode: "factory",
    });
    expect(htmlZh).toContain("隔离自愈中 3 集");
    expect(htmlZh).toContain("隔离待修 3 集");
    expect(htmlZh).toContain("已完成 97 / 100");
    expect(htmlZh).toContain("频道乙：29 / 32（隔离 3）");
    expect(htmlZh).not.toContain("全部就绪 ✓");
    expect(htmlZh).not.toContain("待制作 0 集 ✓");
    expect(htmlZh).not.toContain("片库母版全部就绪 ✓");

    setUiLocale("en");
    const htmlEn = buildAutoCastLiveFloorHtml(view, {
      filter: "delivered",
      search: "",
      selectedEpisodeKey: null,
      showPendingQueues: false,
      notice: "",
      viewMode: "factory",
    });
    expect(htmlEn).toContain("Auto-healing 3");
    expect(htmlEn).toContain("3 quarantined");
    expect(htmlEn).toContain("97 / 100 done");
    expect(htmlEn).toContain("Channel Beta: 29 / 32 (3 quarantined)");
    expect(htmlEn).not.toContain("All ready ✓");
    expect(htmlEn).not.toContain("0 pending ✓");
    expect(htmlEn).not.toContain("All vault masters ready ✓");
    expect(htmlEn).not.toMatch(/[\u4e00-\u9fff]/);
    setUiLocale("zh-CN");
  });

  it("suppresses quarantined_episodes outage while Auto-Repair has 0 exhausted items and formats long error chains cleanly", () => {
    const rawHealing: any = buildSampleV3Snapshot();
    rawHealing.conservation_check.quarantined_count = 2;
    rawHealing.conservation_check.aligned_count -= 2;
    rawHealing.health = {
      state: "outage",
      headline: "隔离区存在 2 集异常剧集待复核",
      headline_en: "2 episode(s) quarantined for review",
      subheadline: "单集连续失败已触发死信隔离",
      subheadline_en: "Per-episode failures triggered isolation",
      reasons: ["quarantined_episodes"],
    };
    rawHealing.alerts = [
      {
        code: "quarantined_episodes",
        level: "critical",
        title: "隔离区存在 2 集异常剧集待复核",
        title_en: "2 episode(s) quarantined for review",
        detail: "单集连续失败已触发死信隔离",
        detail_en: "Per-episode failures triggered isolation",
      },
    ];
    rawHealing.quarantine_repair = {
      enabled: true,
      status: "queued",
      in_flight: false,
      last_poll_at: "2026-12-24T01:00:00Z",
      last_repair_at: null,
      quarantined_active: 2,
      queued_count: 2,
      cooldown_retry_count: 0,
      exhausted_count: 0,
      repaired_total: 12,
      repaired_l1_total: 10,
      repaired_l2_total: 2,
      failed_total: 0,
      max_attempts_per_digest: 2,
      cooldown_sec: 300,
      recent_events: [],
    };

    const normHealing = normalizeV3SnapshotToLiveFloor(rawHealing, "2026-12-24T01:00:05Z")!;
    expect((normHealing.alerts ?? []).some((a) => a.id === "quarantined_episodes")).toBe(false);

    // Once exhausted_count > 0, human alert & structured diagnostic card surface cleanly in zh-CN & zero-CJK en
    const rawExhausted: any = buildSampleV3Snapshot();
    rawExhausted.conservation_check.quarantined_count = 1;
    rawExhausted.conservation_check.aligned_count -= 1;
    rawExhausted.quarantine_repair = {
      ...rawHealing.quarantine_repair,
      quarantined_active: 1,
      queued_count: 0,
      exhausted_count: 1,
      status: "alert",
    };
    rawExhausted.bottlenecks = [
      {
        code: "retry_cover",
        kind: "error",
        stage: "cover",
        stage_label: "封面封装与质检",
        stage_label_en: "Cover & QA Seal",
        level: "critical",
        title: "待复核重试：《石见银山与明朝一条鞭法》（封面封装与质检失败 3 次）",
        title_en: "Retry risk: Iwami Ginzan Silver Tunnels (Cover & QA Seal x3)",
        detail:
          "publish_gate_failed:demo-acct:silver_routes_s01:04_iwami_ginzan_600_hand_chiselled_mine_tunnels_ming_silver:audio_subtitle_desync_blocked:srt_duration_drift(last_srt=304.18s,expected=360.46s)",
        detail_en:
          "publish_gate_failed:demo-acct:silver_routes_s01:04_iwami_ginzan_600_hand_chiselled_mine_tunnels_ming_silver:audio_subtitle_desync_blocked:srt_duration_drift(last_srt=304.18s,expected=360.46s)",
        metric_value: 3,
      },
      {
        code: "retry_audio",
        kind: "error",
        stage: "audio",
        stage_label: "AI 配音合成",
        stage_label_en: "AI Voiceover",
        level: "warn",
        title: "待复核重试：《剂型、规格和浓度》（AI 配音合成失败 1 次）",
        title_en: "Retry risk: Dosage & Concentration (AI Voiceover x1)",
        detail:
          "RuntimeError: render_narration failed:\nTraceback (most recent call last):\nValueError: 旁白配音前置断句/文本门禁未通过: B01: [unannotated_ascii_or_digit_no_norm] 未注音 ['X']",
        detail_en:
          "RuntimeError: render_narration failed:\nTraceback (most recent call last):\nValueError: 旁白配音前置断句/文本门禁未通过: B01: [unannotated_ascii_or_digit_no_norm] 未注音 ['X']",
        metric_value: 1,
      },
    ];

    const normExh = normalizeV3SnapshotToLiveFloor(rawExhausted, "2026-12-24T01:00:05Z")!;
    const viewExh = { liveFloor: normExh, reconciledSeries: [] } as unknown as AutoCastView;

    setUiLocale("zh-CN");
    const htmlZh = buildAutoCastLiveFloorHtml(viewExh, {
      filter: "delivered",
      search: "",
      selectedEpisodeKey: null,
      showPendingQueues: false,
      notice: "",
      viewMode: "factory",
    });
    expect(htmlZh).toContain("ac-lf-alert-toolbar");
    expect(htmlZh).toContain("封包前音画字幕时长一致性校验未通过");
    expect(htmlZh).toContain("字幕末尾 304.18s");
    expect(htmlZh).toContain("预期时长 360.46s");
    expect(htmlZh).toContain("涉及段落 B01");
    expect(htmlZh).toContain("查看原始诊断码");
    expect(htmlZh).toContain("<details class=\"ac-lf-alert-raw\">");

    setUiLocale("en");
    const htmlEn = buildAutoCastLiveFloorHtml(viewExh, {
      filter: "delivered",
      search: "",
      selectedEpisodeKey: null,
      showPendingQueues: false,
      notice: "",
      viewMode: "factory",
    });
    expect(htmlEn).toContain("Pre-seal audio/subtitle duration gate blocked");
    expect(htmlEn).toContain("SRT end 304.18s");
    expect(htmlEn).toContain("Expected 360.46s");
    expect(htmlEn).toContain("Beats B01");
    expect(htmlEn).toContain("Raw diagnostic detail");
    expect(htmlEn).not.toMatch(/[\u4e00-\u9fff]/);
    setUiLocale("zh-CN");
  });

  it("renders per-plugin stage_plugins pills on stage_engine card and scopes node fence strictly to installed plugins", () => {
    const raw = buildSampleV3Snapshot();
    raw.edition_telemetry = {
      schema: "opl.production_edition_telemetry.v1",
      generatedAt: "2026-12-24T12:00:00Z",
      targetEdition: "2.4",
      targetEditionCode: "Std 2.4",
      headTargetEdition: "2.8",
      headTargetEditionCode: "Std 2.8",
      totalAnimations: 100,
      vaultAtTargetCount: 100,
      vaultBelowTargetCount: 0,
      vaultAtHeadCount: 98,
      vaultBelowHeadCount: 2,
      vaultAtHeadPct: 98,
      vaultByEdition: { "2.8": 98, "2.6": 2 },
      subEngineUpgradePlanCounts: { no_op: 98, stage_and_film_only: 2 },
      subEngines: {
        stage_engine: {
          engineId: "stage_engine",
          labelZh: "舞台动画与运镜引擎",
          labelEn: "2.5D Stage & Camera Engine",
          latestSemver: "2.7.0",
          latestSemverLabel: "v2.7.0",
          requiredFloorSemver: "2.2.0",
          upgradeCostAction: "stage_and_film_only",
          totalCount: 100,
          readyCount: 98,
          laggingCount: 2,
          readyPct: 98,
          bySemver: { "2.7.0": 100 },
          stagePluginsOrder: [
            "papercut_theatre",
            "motion_editorial",
            "manim_mechanism",
            "three_npr_3d",
            "stage_chrome",
            "paper_theatre",
          ],
          stagePlugins: {
            papercut_theatre: {
              pluginId: "papercut_theatre",
              labelZh: "立体剪纸",
              labelEn: "Papercut",
              latestSemver: "2.7.0",
              requiredFloorSemver: "2.2.0",
              episodeCount: 95,
              readyCount: 95,
              laggingCount: 0,
              dominantSemver: "2.7.0",
              bySemver: { "2.7.0": 95 },
            },
            motion_editorial: {
              pluginId: "motion_editorial",
              labelZh: "信息杂志",
              labelEn: "Editorial",
              latestSemver: "3.0.0",
              requiredFloorSemver: "3.0.0",
              episodeCount: 5,
              readyCount: 5,
              laggingCount: 0,
              dominantSemver: "3.0.0",
              bySemver: { "3.0.0": 5 },
            },
            three_npr_3d: {
              pluginId: "three_npr_3d",
              labelZh: "3D 剖面",
              labelEn: "3D NPR",
              latestSemver: "3.0.1",
              requiredFloorSemver: "3.0.1",
              episodeCount: 4,
              readyCount: 2,
              laggingCount: 2,
              dominantSemver: "3.0.0",
              bySemver: { "3.0.1": 2, "3.0.0": 2 },
            },
            manim_mechanism: {
              pluginId: "manim_mechanism",
              labelZh: "Manim 动力学",
              labelEn: "Manim",
              latestSemver: "3.0.0",
              requiredFloorSemver: "3.0.0",
              episodeCount: 0,
              readyCount: 0,
              laggingCount: 0,
              dominantSemver: "3.0.0",
              bySemver: {},
            },
            stage_chrome: {
              pluginId: "stage_chrome",
              labelZh: "舞台外框",
              labelEn: "Chrome",
              latestSemver: "3.0.0",
              requiredFloorSemver: "3.0.0",
              episodeCount: 0,
              readyCount: 0,
              laggingCount: 0,
              dominantSemver: "3.0.0",
              bySemver: {},
            },
            paper_theatre: {
              pluginId: "paper_theatre",
              labelZh: "早期纸剧场",
              labelEn: "Paper Legacy",
              latestSemver: "2.2.0",
              requiredFloorSemver: "1.0.0",
              episodeCount: 0,
              readyCount: 0,
              laggingCount: 0,
              dominantSemver: "2.2.0",
              bySemver: {},
            },
          },
        },
      },
      accounts: {},
    };
    raw.nodes = [
      {
        node_id: "WS-NODE-A",
        role: "render-worker",
        status: "online",
        slots: {
          render_ok: true,
          render_total: 2,
          sub_engines: { stage_engine: "2.7.0", subtitle_engine: "2.7.0" },
          stage_plugins: { papercut_theatre: "2.7.0" },
        },
      },
      {
        node_id: "WS-NODE-B",
        role: "render-worker",
        status: "online",
        slots: {
          render_ok: true,
          render_total: 2,
          sub_engines: { stage_engine: "2.7.0", subtitle_engine: "2.7.0" },
          stage_plugins: { papercut_theatre: "2.7.0", three_npr_3d: "3.0.0" },
        },
      },
    ];

    const norm = normalizeV3SnapshotToLiveFloor(raw, "2026-12-24T12:00:05Z")!;
    const nA = norm.nodes.find((n) => n.nodeId === "WS-NODE-A")!;
    const nB = norm.nodes.find((n) => n.nodeId === "WS-NODE-B")!;
    expect(nA.versionFenceState).toBe("aligned");
    expect(nA.laggingSubEngines).toEqual([]);
    expect(nB.versionFenceState).toBe("lagging");
    expect(nB.laggingSubEngines).toEqual(["stage_plugin:three_npr_3d:3.0.0<3.0.1"]);

    const view = { liveFloor: norm, reconciledSeries: [] } as unknown as AutoCastView;
    setUiLocale("zh-CN");
    const htmlZh = buildAutoCastLiveFloorHtml(view, {
      filter: "delivered",
      search: "",
      selectedEpisodeKey: null,
      showPendingQueues: false,
      notice: "",
      viewMode: "factory",
    });
    expect(htmlZh).toContain(">3 插件<");
    expect(htmlZh).toContain('data-stage-plugin="papercut_theatre"');
    expect(htmlZh).toContain("立体剪纸 v2.7.0 · 95");
    expect(htmlZh).toContain("3D 剖面 v3.0.0 · 4");
    expect(htmlZh).toContain("待升 2");
    expect(htmlZh).toContain('data-stage-plugins-standby="3"');
    expect(htmlZh).toContain("+3 插件就绪");
    expect(htmlZh).toContain("舞台插件 [3D 剖面] v3.0.0（需 v3.0.1+）");

    setUiLocale("en");
    const htmlEn = buildAutoCastLiveFloorHtml(view, {
      filter: "delivered",
      search: "",
      selectedEpisodeKey: null,
      showPendingQueues: false,
      notice: "",
      viewMode: "factory",
    });
    expect(htmlEn).toContain(">3 plugins<");
    expect(htmlEn).toContain("Papercut v2.7.0 · 95");
    expect(htmlEn).toContain("3D NPR v3.0.0 · 4");
    expect(htmlEn).toContain("2 lag");
    expect(htmlEn).toContain("+3 ready");
    expect(htmlEn).toContain("Stage Plugin [3D NPR] v3.0.0 (requires v3.0.1+)");
    expect(htmlEn).not.toMatch(/[\u4e00-\u9fff]/);
    setUiLocale("zh-CN");
  });

  it("reports honest queued, cooldown, and running worker pool states without faking WS-M5 slots", () => {
    const nowIso = "2026-12-24T14:40:00Z";
    const baseRaw: Record<string, unknown> = {
      ...buildSampleV3Snapshot(),
      generated_at: nowIso,
      active_leases: [],
      nodes: [
        {
          node_id: "ws-m5",
          role: "reconciler+tts-worker+render-worker",
          status: "online",
          last_seen_at: nowIso,
          capabilities: ["tts", "srt", "render"],
          slots: { render_ok: true, render_busy: 0, render_total: 2, tts_ok: true, tts_busy: 0, tts_total: 2 },
        },
        {
          node_id: "pub-03",
          role: "publisher",
          status: "online",
          last_seen_at: nowIso,
          capabilities: ["publisher"],
          slots: { publish_profiles: 3 },
        },
      ],
      accounts: {
        "acct-alpha": {
          account_id: "acct-alpha",
          display_name: "Alpha Studio",
          display_name_en: "Alpha Studio",
          total_active: 100,
          vault_ready_count: 91,
          unpublished_build_pending_count: 7,
          aligned_count: 80,
          vault_pending_count: 9,
          live_pending_count: 11,
          quarantined_count: 0,
          blocked_compliance_count: 0,
          action_breakdown: {
            build_audio: 8,
            build_srt: 0,
            build_video: 1,
            build_cover: 0,
            publish_new: 11,
            swap_video: 0,
            swap_cover: 0,
            swap_carousel: 0,
            republish_deleted: 0,
          },
        },
      },
      conservation_check: {
        total_active: 100,
        aligned_count: 80,
        vault_pending_count: 9,
        live_pending_count: 11,
        quarantined_count: 0,
        blocked_compliance_count: 0,
        sum_partitions: 100,
        zero_duplicate_active_leases: true,
        ok: true,
      },
      throughput: {
        window_min: 60,
        committed_stages: 4,
        published_acks: 0,
        ep_per_hour: 0,
        by_action: {
          build_audio: { committed: 4, failed: 0, published_ack: 0, avg_duration_ms: 210000, sampled_count: 4 },
        },
      },
    };

    // 1. Backlog present + 0 active leases + no cooldown -> queued (NOT running / WS-M5)
    const queuedNorm = normalizeV3SnapshotToLiveFloor(baseRaw, nowIso)!;
    const qPool = queuedNorm.workerPools.find((p) => p.poolId === "acct-alpha-vault")!;
    expect(qPool.state).toBe("queued");
    expect(qPool.workers).toBe(0);
    expect(qPool.nodeId).toBe("");
    expect(queuedNorm.guardian.poolsRunning).toBe(0);
    const qView = { liveFloor: queuedNorm, reconciledSeries: [] } as unknown as AutoCastView;
    const pageState = {
      filter: "delivered" as const,
      search: "",
      selectedEpisodeKey: null,
      showPendingQueues: false,
      notice: "",
      viewMode: "factory" as const,
    };
    setUiLocale("zh-CN");
    const qHtmlZh = buildAutoCastLiveFloorHtml(qView, pageState);
    const qPoolsHtmlZh = qHtmlZh.slice(qHtmlZh.indexOf('id="ac-lf-pools-details"'));
    expect(qPoolsHtmlZh).toContain("队列待认领");
    expect(qPoolsHtmlZh).toContain("暂无工位认领");
    expect(qPoolsHtmlZh).toContain("1 待认领/冷却");
    expect(qPoolsHtmlZh).not.toContain("正在制作");
    expect(qHtmlZh).toContain("待处理 8 集 · 均耗 210s/集");
    setUiLocale("en");
    const qHtmlEn = buildAutoCastLiveFloorHtml(qView, pageState);
    expect(qHtmlEn).toContain("Queued");
    expect(qHtmlEn).toContain("No active slot");
    expect(qHtmlEn).toContain("8 queued · Avg 210s/item");
    expect(qHtmlEn).not.toMatch(/[\u4e00-\u9fff]/);

    // 2. Backlog present + active worker_health cooldown -> cooldown pool & video COOLDOWN ERR
    const cooledRaw = {
      ...baseRaw,
      worker_health: [
        {
          worker_node: "ws-m5",
          action_kind: "build_video",
          consecutive_failures: 6,
          total_failures: 6,
          total_commits: 96,
          cooldown_until: "2026-12-24T14:50:26Z",
          last_error_code: "FileNotFoundError",
        },
      ],
    };
    const cooledNorm = normalizeV3SnapshotToLiveFloor(cooledRaw, nowIso)!;
    const cPool = cooledNorm.workerPools.find((p) => p.poolId === "acct-alpha-vault")!;
    expect(cPool.state).toBe("cooldown");
    expect(cPool.workers).toBe(0);
    expect(cPool.detail).toContain("连续失败 6 次，冷却中");
    const cVideoStage = cooledNorm.stages.find((s) => s.id === "video")!;
    expect(cVideoStage.bottleneckKind).toBe("error");
    expect(cVideoStage.bottleneckLabel).toBe("冷却报错");
    const cView = { liveFloor: cooledNorm, reconciledSeries: [] } as unknown as AutoCastView;
    setUiLocale("zh-CN");
    const cHtmlZh = buildAutoCastLiveFloorHtml(cView, pageState);
    expect(cHtmlZh).toContain("冷却重试中");
    expect(cHtmlZh).toContain("冷却报错");
    setUiLocale("en");
    const cHtmlEn = buildAutoCastLiveFloorHtml(cView, pageState);
    expect(cHtmlEn).toContain("Cooldown");
    expect(cHtmlEn).toContain("COOLDOWN ERR");
    expect(cHtmlEn).not.toMatch(/[\u4e00-\u9fff]/);

    // 3. Active build_audio lease on WS-3090 -> running with exact node and 1 slot
    const runningRaw = {
      ...baseRaw,
      active_leases: [
        {
          lease_id: "lease_audio_1",
          episode_key: "acct-alpha:demo_ser:ep01",
          account_id: "acct-alpha",
          series_display_name: "Demo Series",
          title: "Sample Voice Ep",
          action_kind: "build_audio",
          worker_node: "ws-3090",
          claimed_at: "2026-12-24T14:39:30Z",
        },
      ],
    };
    const runNorm = normalizeV3SnapshotToLiveFloor(runningRaw, nowIso)!;
    const rPool = runNorm.workerPools.find((p) => p.poolId === "acct-alpha-vault")!;
    expect(rPool.state).toBe("running");
    expect(rPool.workers).toBe(1);
    expect(rPool.nodeId).toBe("WS-3090");
    expect(rPool.currentItem).toBe("Sample Voice Ep");
    expect(rPool.heartbeatAgeSec).toBe(30);
    expect(runNorm.guardian.poolsRunning).toBe(1);
    setUiLocale("zh-CN");
    const rHtmlZh = buildAutoCastLiveFloorHtml({ liveFloor: runNorm, reconciledSeries: [] } as unknown as AutoCastView, pageState);
    expect(rHtmlZh).toContain("正在制作");
    expect(rHtmlZh).toContain("WS-3090");
  });

  it("surfaces swap_copy and active cooldown_policy hold badges across KPIs, Stage 8 breakdown, and account cards", () => {
    const nowIso = "2026-12-26T00:00:00Z";
    const holdUntil = "2027-01-01T23:59:59+08:00";
    const raw = {
      schema: "opl.autocast.dashboard_snapshot.v3",
      generated_at: nowIso,
      invariants_ok: true,
      health: { state: "operational", headline: "OK", subheadline: "" },
      conservation_check: {
        total_active: 350,
        aligned_count: 100,
        vault_pending_count: 0,
        live_pending_count: 250,
        quarantined_count: 0,
        blocked_compliance_count: 0,
        sum_partitions: 350,
        zero_duplicate_active_leases: true,
        ok: true,
      },
      queue_depth: { vault_pending: 0, live_pending: 250, active_leases: 0, quarantined: 0 },
      accounts: {
        "demo-med": {
          account_id: "demo-med",
          display_name: "Demo Med",
          display_name_en: "Demo Med",
          total_active: 350,
          aligned_count: 100,
          vault_pending_count: 0,
          live_pending_count: 250,
          quarantined_count: 0,
          blocked_compliance_count: 0,
          conservation_ok: true,
          action_breakdown: {
            swap_video: 10,
            swap_cover: 0,
            swap_copy: 107,
            swap_carousel: 0,
            publish_new: 133,
            republish_deleted: 0,
          },
        },
      },
      overview: {
        accounts_meta: {
          "demo-med": {
            account_id: "demo-med",
            display_name: "Demo Med",
            display_name_en: "Demo Med",
            cooldown_policy: {
              enabled: true,
              reason: "Post-warning 7d cooldown",
              action_holds: {
                publish_new: holdUntil,
                swap_copy: holdUntil,
                swap_cover: holdUntil,
                republish_deleted: holdUntil,
                swap_carousel: holdUntil,
                original_backfill: holdUntil,
              },
            },
          },
        },
      },
      nodes: [
        {
          node_id: "pub-03",
          role: "publisher",
          status: "online",
          capabilities: ["publisher"],
          slots: {
            publish_profiles: 1,
            publish_busy: 0,
            accounts_runtime: {
              "demo-med": { dispatch_state: "queue_idle", logged_in_verified: true },
            },
          },
        },
      ],
      active_leases: [],
      throughput: { window_min: 60, committed_stages: 0, published_acks: 0, ep_per_hour: 0, by_action: {} },
      quarantined_top: [],
    };
    const lf = normalizeV3SnapshotToLiveFloor(raw, nowIso)!;
    expect(lf.workloads.inPlaceUpdate.remaining).toBe(117);
    expect(lf.workloads.inPlaceUpdate.note).toContain("待换文案 107");
    expect(lf.workloads.inPlaceUpdate.noteEn).toContain("Copy 107");
    expect(lf.workloads.inPlaceUpdate.subItems).toContain("Demo Med：视频 10 · 文案 107");
    const pubStage = lf.stages.find((s) => s.id === "publish");
    expect(pubStage?.detail).toContain("换文案 107");
    expect(pubStage?.queuedBreakdown?.some((b) => b.key === "swap_copy" && b.count === 107)).toBe(true);

    setUiLocale("zh-CN");
    vi.useFakeTimers();
    try {
      vi.setSystemTime(new Date(nowIso));
      const htmlZh = buildAutoCastLiveFloorHtml(
        { liveFloor: lf, reconciledSeries: [] } as unknown as AutoCastView,
        { view: "factory", liveAccountFilter: null } as unknown as Parameters<typeof buildAutoCastLiveFloorHtml>[1],
      );
      expect(htmlZh).toContain("换文案 107");
      expect(htmlZh).toContain("冷静期冻结至 01-01");
      expect(htmlZh).toContain("冻结 6 类写入");
    } finally {
      vi.useRealTimers();
    }
  });
  it("enforces Fail-Safe zero-raw-code leak on unregistered machine strings & consumes RFC 9457 dual-plane bottlenecks + L0 tier", () => {
    const nowIso = "2026-12-26T08:00:00Z";
    const raw: Record<string, unknown> = {
      schema: "opl.autocast.dashboard_snapshot.v3",
      schema_version: "3.2",
      generated_at: nowIso,
      window_min: 60,
      invariants_ok: true,
      conservation_check: {
        total_active: 10,
        aligned_count: 8,
        vault_pending_count: 0,
        live_pending_count: 0,
        quarantined_count: 2,
        blocked_compliance_count: 0,
        sum_partitions: 10,
        zero_duplicate_active_leases: true,
        ok: true,
      },
      queue_depth: { vault_pending: 0, live_pending: 0, active_leases: 0, quarantined: 2 },
      quarantine_repair: {
        enabled: true,
        status: "alert",
        in_flight: false,
        quarantined_active: 2,
        queued_count: 0,
        cooldown_retry_count: 0,
        exhausted_count: 2,
        repaired_total: 19,
        repaired_l0_total: 18,
        repaired_l1_total: 1,
        repaired_l2_total: 0,
        failed_total: 0,
        recent_events: [
          {
            at: nowIso,
            episode_key: "demo-med:bilibili-remaster:s01__ep04",
            account_id: "demo-med",
            account_display_name: "医学科普示例",
            series_id: "bilibili-remaster",
            series_display_name: "家庭常备药小剧场",
            item_id: "s01__ep04",
            title: "腹泻补液盐精确冲调指南",
            stage: "cover",
            retry_stage: "cover",
            category: "stage_wiring",
            tier: "L0_control_plane",
            status: "repaired",
            ok: true,
            attempts: 1,
            changed_files: [],
            summary: "L0 控制面自愈已将无需执行的 cover 阶段收敛为 skipped 并解除误隔离",
            summary_en: "L0 control-plane converged inapplicable cover stage to skipped",
          },
        ],
      },
      accounts: {
        "demo-med": {
          account_id: "demo-med",
          display_name: "医学科普示例",
          display_name_en: "Demo Med",
          total_active: 10,
          aligned: 8,
          vault_pending: 0,
          live_pending: 0,
          quarantined: 2,
          blocked_compliance: 0,
          action_breakdown: {},
        },
      },
      nodes: [],
      active_leases: [],
      throughput: { window_min: 60, committed_stages: 0, published_acks: 0, ep_per_hour: 0, by_action: {} },
      bottlenecks: [
        {
          code: "retry_video",
          kind: "error",
          stage: "video",
          stage_label: "画面渲染",
          stage_label_en: "Rendering",
          level: "critical",
          title: "待复核重试：《腹泻补液盐精确冲调指南》（画面渲染失败 3 次）",
          title_en: "Retry risk: 腹泻补液盐精确冲调指南 (Rendering x3)",
          detail: "brand_new_internal_err:acct_x:chan_y:slug_alpha__slug_beta_very_long_tail",
          detail_en: "brand_new_internal_err:acct_x:chan_y:slug_alpha__slug_beta_very_long_tail",
          metric_value: 3,
        },
        {
          code: "retry_cover",
          kind: "error",
          stage: "cover",
          stage_label: "封面质检",
          stage_label_en: "Cover QA",
          level: "warn",
          title: "待复核重试：《口服补液盐冲调误区》（封面质检失败 1 次）",
          title_en: "Retry risk: ORS Dilution Guide (Cover QA x1)",
          detail: "重制母版通道无需独立封面工序，控制面将自动标记为跳过并解除误隔离。",
          detail_en: "Remaster channel skips standalone cover stage; control plane will auto-converge to skipped.",
          problem_type: "urn:opl:autocast:problem:stage-wiring-orphan-cover",
          failure_domain: "stage_wiring",
          auto_repair_tier: "L0_control_plane",
          chips: ["L0 零Token自愈", "跳过封面工序"],
          chips_en: ["L0 Auto-Skip", "Skip cover stage"],
          action_hint: "无需人工介入，状态中枢自动收敛。",
          action_hint_en: "No manual intervention needed.",
          raw_diagnostic: "missing_canonical_narration:demo-med:bilibili-remaster:s01__ep04",
          metric_value: 1,
        },
      ],
      quarantined_top: [],
    };

    const lf = normalizeV3SnapshotToLiveFloor(raw, nowIso)!;
    expect((lf.alerts ?? []).some((a) => a.problemType === "urn:opl:autocast:problem:stage-wiring-orphan-cover")).toBe(true);

    for (const locale of ["zh-CN", "en"] as const) {
      setUiLocale(locale);
      const html = buildAutoCastLiveFloorHtml(
        { liveFloor: lf, reconciledSeries: [] } as unknown as AutoCastView,
        { view: "factory", liveAccountFilter: null } as unknown as Parameters<typeof buildAutoCastLiveFloorHtml>[1],
      );
      // Primary alert summaries (<p class="ac-lf-alert-summary">...) MUST NEVER contain raw machine codes
      const summaries = Array.from(html.matchAll(/<p class="ac-lf-alert-summary">([\s\S]*?)<\/p>/g), (m) => m[1] || "");
      expect(summaries.length).toBeGreaterThanOrEqual(2);
      for (const sum of summaries) {
        expect(sum).not.toContain("brand_new_internal_err");
        expect(sum).not.toContain("slug_alpha__slug_beta");
        expect(sum).not.toContain("missing_canonical_narration");
      }
      // Raw diagnostics MUST still be preserved inside collapsed <details class="ac-lf-alert-raw">
      expect(html).toContain("brand_new_internal_err:acct_x:chan_y:slug_alpha__slug_beta_very_long_tail");
      expect(html).toContain("missing_canonical_narration:demo-med:bilibili-remaster:s01__ep04");
      expect(html).toContain(locale === "en" ? "L0 Control 18" : "L0 编排 18");
    }
    setUiLocale("zh-CN");
  });

  it("renders multi-platform breakdown, independent cooldown tags, linked filters, legacy fallback, and CJK-free English", () => {
    const nowIso = "2027-01-01T03:00:00Z";
    const multiSnap: Record<string, unknown> = {
      ...buildSampleV3Snapshot(),
      generated_at: nowIso,
      by_platform: {
        xiaohongshu: {
          total_active: 30,
          aligned_count: 10,
          asset_ready_count: 0,
          vault_pending_count: 0,
          live_pending_count: 20,
          publish_new_count: 12,
          swap_count: 8,
          swap_video_count: 5,
          swap_cover_count: 3,
          quarantined_count: 0,
          blocked_compliance_count: 0,
          premiere_buckets: {
            total: 12,
            auto_scheduled: 4,
            cooldown_frozen: 8,
            awaiting_owner: 0,
            held: 0,
            platform_standby: 0,
          },
        },
        bilibili: {
          total_active: 14,
          aligned_count: 4,
          asset_ready_count: 6,
          vault_pending_count: 0,
          live_pending_count: 4,
          publish_new_count: 4,
          swap_count: 0,
          quarantined_count: 0,
          blocked_compliance_count: 0,
          premiere_buckets: {
            total: 4,
            auto_scheduled: 4,
            cooldown_frozen: 0,
            awaiting_owner: 0,
            held: 0,
            platform_standby: 0,
          },
        },
      },
      premiere_buckets: {
        total: 16,
        auto_scheduled: 8,
        cooldown_frozen: 8,
        awaiting_owner: 0,
        held: 0,
        platform_standby: 0,
      },
      warmup_status: {
        "acct-alpha": {
          unlock_state: "cooldown_frozen",
          cooldown_publish_until: "2027-01-05T00:00:00+08:00",
        },
      },
      accounts: {
        "acct-alpha": {
          account_id: "acct-alpha",
          display_name: "Alpha Studio",
          display_name_en: "Alpha Studio",
          total_active: 36,
          aligned_count: 14,
          asset_ready_count: 6,
          vault_pending_count: 0,
          live_pending_count: 16,
          quarantined_count: 0,
          blocked_compliance_count: 0,
          conservation_ok: true,
          action_breakdown: { none: 14, publish_new: 12, swap_video: 4 },
          by_platform: {
            xiaohongshu: {
              total_active: 22,
              aligned_count: 10,
              vault_pending_count: 0,
              live_pending_count: 12,
              publish_new_count: 8,
              swap_count: 4,
              quarantined_count: 0,
              blocked_compliance_count: 0,
              premiere_buckets: {
                total: 8,
                auto_scheduled: 0,
                cooldown_frozen: 8,
                awaiting_owner: 0,
                held: 0,
              },
            },
            bilibili: {
              total_active: 14,
              aligned_count: 4,
              asset_ready_count: 6,
              vault_pending_count: 0,
              live_pending_count: 4,
              publish_new_count: 4,
              swap_count: 0,
              quarantined_count: 0,
              blocked_compliance_count: 0,
              premiere_buckets: {
                total: 4,
                auto_scheduled: 4,
                cooldown_frozen: 0,
                awaiting_owner: 0,
                held: 0,
              },
            },
          },
        },
        "acct-pro": {
          account_id: "acct-pro",
          display_name: "Beta Pro",
          display_name_en: "Beta Pro",
          total_active: 8,
          aligned_count: 0,
          vault_pending_count: 0,
          live_pending_count: 8,
          quarantined_count: 0,
          blocked_compliance_count: 0,
          conservation_ok: true,
          action_breakdown: { publish_new: 4, swap_cover: 4 },
          by_platform: {
            xiaohongshu: {
              total_active: 8,
              aligned_count: 0,
              vault_pending_count: 0,
              live_pending_count: 8,
              publish_new_count: 4,
              swap_count: 4,
              quarantined_count: 0,
              blocked_compliance_count: 0,
              premiere_buckets: {
                total: 4,
                auto_scheduled: 4,
                cooldown_frozen: 0,
                awaiting_owner: 0,
                held: 0,
              },
            },
          },
        },
      },
      schedules: {
        in_place: [
          {
            wave_id: "acct-alpha-in-place",
            account_id: "acct-alpha",
            platform: "xiaohongshu",
            account_label: "Alpha Studio",
            account_label_en: "Alpha Studio",
            wave_title: "原位换片（视频 4）",
            wave_title_en: "In-place swap (video 4)",
            total: 14,
            completed: 10,
            ready_on_vault: 4,
            remaining: 4,
            status: "running",
            eta_label: "约 1h",
            eta_label_en: "~1h",
          },
          {
            wave_id: "acct-alpha-bilibili-in-place",
            account_id: "acct-alpha",
            platform: "bilibili",
            account_label: "Alpha Studio",
            account_label_en: "Alpha Studio",
            wave_title: "原位换片（视频 2）",
            wave_title_en: "In-place swap (video 2)",
            total: 6,
            completed: 4,
            ready_on_vault: 2,
            remaining: 2,
            status: "running",
            eta_label: "约 0.5h",
            eta_label_en: "~0.5h",
          },
        ],
        premiere: [
          {
            day_key: "acct-alpha:bilibili:2027-01-01",
            iso_date: "2027-01-01",
            day_offset: 0,
            account_id: "acct-alpha",
            platform: "bilibili",
            account_label: "Alpha Studio",
            account_label_en: "Alpha Studio",
            episode_count: 1,
            cumulative_after: 1,
            account_total_queued: 4,
            series_summary: "长片系列 × 1 集",
            series_summary_en: "Longform x 1",
            first_episode_title: "Bili Ep 01",
            last_episode_title: "Bili Ep 01",
          },
          {
            day_key: "acct-pro:2027-01-01",
            iso_date: "2027-01-01",
            day_offset: 0,
            account_id: "acct-pro",
            platform: "xiaohongshu",
            account_label: "Beta Pro",
            account_label_en: "Beta Pro",
            episode_count: 4,
            cumulative_after: 4,
            account_total_queued: 4,
            series_summary: "图文系列 × 4 集",
            series_summary_en: "Short series x 4",
            first_episode_title: "XHS Ep 01",
            last_episode_title: "XHS Ep 04",
          },
        ],
      },
      overview: {
        accounts_meta: {
          "acct-alpha": { display_name: "Alpha Studio", display_name_en: "Alpha Studio", primary_platform: "xiaohongshu" },
          "acct-pro": { display_name: "Beta Pro", display_name_en: "Beta Pro", primary_platform: "xiaohongshu" },
        },
        series: [
          {
            account_id: "acct-alpha",
            series_id: "s01_xhs",
            target_platform: "xiaohongshu",
            display_name: "XHS Series Alpha",
            planned_count: 1,
            sealed_count: 1,
            live_verified_count: 0,
            live_outdated_count: 0,
            staged_pending_count: 1,
            local_only_count: 0,
            episodes: [{ id: "01", n: 1, t: "XHS First Ep", st: "staged_pending_publish", act: "publish_new" }],
          },
          {
            account_id: "acct-alpha",
            series_id: "bilibili-longform",
            target_platform: "bilibili",
            display_name: "Bili Longform Alpha",
            planned_count: 1,
            sealed_count: 1,
            live_verified_count: 0,
            live_outdated_count: 0,
            staged_pending_count: 1,
            local_only_count: 0,
            episodes: [{ id: "bili_01", n: 1, t: "Bili Feature 01", st: "staged_pending_publish", act: "publish_new" }],
          },
        ],
      },
    };

    const lf = normalizeV3SnapshotToLiveFloor(multiSnap as never, nowIso)!;
    expect(lf.premiereSchedule?.map((p) => p.platform)).toEqual(["bilibili", "xiaohongshu"]);
    expect(lf.inPlaceSchedule?.[0]?.platform).toBe("xiaohongshu");

    const view = {
      liveFloor: lf,
      reconciledSeries: [
        {
          accountId: "acct-alpha",
          seriesId: "s01_xhs",
          targetPlatform: "xiaohongshu",
          displayName: "XHS Series Alpha",
          plannedCount: 1,
          sealedCount: 1,
          liveVerifiedCount: 0,
          liveOutdatedCount: 0,
          stagedPendingCount: 1,
          localOnlyCount: 0,
          episodes: [{ episodeId: "01", episodeNumber: 1, title: "XHS First Ep", stage: "staged_pending_publish", pendingAction: "publish_new" }],
        },
        {
          accountId: "acct-alpha",
          seriesId: "bilibili-longform",
          targetPlatform: "bilibili",
          displayName: "Bili Longform Alpha",
          plannedCount: 1,
          sealedCount: 1,
          liveVerifiedCount: 0,
          liveOutdatedCount: 0,
          stagedPendingCount: 1,
          localOnlyCount: 0,
          episodes: [{ episodeId: "bili_01", episodeNumber: 1, title: "Bili Feature 01", stage: "staged_pending_publish", pendingAction: "publish_new" }],
        },
      ],
    } as unknown as AutoCastView;

    setUiLocale("zh-CN");
    const zhHtml = buildAutoCastLiveFloorHtml(
      view,
      { view: "factory", liveAccountFilter: null } as unknown as Parameters<typeof buildAutoCastLiveFloorHtml>[1],
    );
    expect(zhHtml).toContain("data-lf-plat=\"xiaohongshu\"");
    expect(zhHtml).toContain("data-lf-plat=\"bilibili\"");
    expect(zhHtml).toContain("ac-lf-subitem-plat-row");
    expect(zhHtml).toContain("ac-lf-v3-acct-plats");
    expect(zhHtml).toContain("data-lf-sched-plat=\"bilibili\"");
    expect(zhHtml).toContain("data-lf-inplace-plat=\"xiaohongshu\"");
    expect(zhHtml).toContain("role=\"region\"");

    // Cooldown pill MUST attach ONLY to Xiaohongshu row, NEVER to Bilibili row
    const platRows = Array.from(zhHtml.matchAll(/<div class="ac-lf-v3-acct-plat-row">([\s\S]*?)<\/div>/g), (m) => m[1] || "");
    const xhsRow = platRows.find((r) => r.includes("is-plat-xhs") && r.includes("冷静至"));
    const biliRow = platRows.find((r) => r.includes("is-plat-bili"));
    expect(xhsRow).toContain("冷静至 01-05");
    expect(biliRow).toBeTruthy();
    expect(biliRow).not.toContain("冷静至");

    // Filtering by Bilibili shows only Bilibili series & schedules and auto-expands pending_queue
    const filteredHtml = buildAutoCastLiveFloorHtml(
      view,
      {
        view: "factory",
        liveAccountFilter: null,
        livePlatformFilter: "bilibili",
        liveSchedulePlatformFilter: "bilibili",
      } as unknown as Parameters<typeof buildAutoCastLiveFloorHtml>[1],
    );
    expect(filteredHtml).toContain("Bili Longform Alpha");
    expect(filteredHtml).not.toContain("XHS Series Alpha");
    expect(filteredHtml).toContain("长片系列 × 1 集");
    expect(filteredHtml).not.toContain("图文系列 × 4 集");

    // English locale parity: zero CJK in multi-platform UI badges/toolbars/summary
    setUiLocale("en");
    const enHtml = buildAutoCastLiveFloorHtml(
      view,
      { view: "factory", liveAccountFilter: null } as unknown as Parameters<typeof buildAutoCastLiveFloorHtml>[1],
    );
    const platChips = Array.from(enHtml.matchAll(/class="ac-plat-chip[^"]*"[^>]*>([\s\S]*?)<\/button>/g), (m) => m[1] || "");
    expect(platChips.length).toBeGreaterThanOrEqual(2);
    for (const chip of platChips) {
      expect(/[\u4e00-\u9fff]/.test(chip)).toBe(false);
    }
    expect(enHtml).toContain("Longform x 1");
    expect(enHtml).toContain(" | ");
    expect(enHtml).not.toContain(" ｜ ");
    setUiLocale("zh-CN");

    // Legacy snapshot fallback without by_platform or platform on schedules
    const legacySnap = buildSampleV3Snapshot();
    const legacyLf = normalizeV3SnapshotToLiveFloor(legacySnap as never, nowIso)!;
    expect(() =>
      buildAutoCastLiveFloorHtml(
        { liveFloor: legacyLf, reconciledSeries: [] } as unknown as AutoCastView,
        { view: "factory", liveAccountFilter: null } as unknown as Parameters<typeof buildAutoCastLiveFloorHtml>[1],
      ),
    ).not.toThrow();
  });
});
