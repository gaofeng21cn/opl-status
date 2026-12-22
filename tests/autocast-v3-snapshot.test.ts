import { describe, expect, it } from "vitest";
import { normalizeV3SnapshotToLiveFloor } from "../src/routes/autocast.ts";
import type { AutoCastV3DashboardSnapshot, AutoCastView } from "../src/types.ts";
import { setUiLocale } from "../web/shared/i18n.ts";
import { buildAutoCastLiveFloorHtml } from "../web/views/autocast-live-floor.ts";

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
    expect(norm?.collectorHost).toBe("OPL-V3-STATE-HUB");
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
    expect(htmlZh).toContain("V3 守恒恒等 · 60 对齐 + 15 库待算 + 25 平台待同步 + 0 隔离 = 100");
    expect(htmlZh).toContain("吞吐率 42 集/小时（近 60m 落盘 18 · 发布回执 24）");
    expect(htmlZh).toContain("首发储备 32/32 (2026-12-23)");

    setUiLocale("en");
    const htmlEn = buildAutoCastLiveFloorHtml(acView, state);
    expect(htmlEn).toContain("ac-lf-v3-conservation-card");
    expect(htmlEn).toContain("V3 Conserved · 60 aligned + 15 vault + 25 live + 0 quarantined = 100");
    expect(htmlEn).toContain("Throughput 42 ep/h (60m commits 18 · acks 24)");
    expect(htmlEn).toContain("Launch Reserve 32/32 (2026-12-23)");
    expect(htmlEn).not.toMatch(/[\u4e00-\u9fff]/);
    setUiLocale("zh-CN");
  });
});
