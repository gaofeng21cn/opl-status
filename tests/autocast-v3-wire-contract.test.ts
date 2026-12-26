import { describe, expect, it } from "vitest";
import { buildAutoCastView, ingestRawAutoCastLiveFloorSnapshot, normalizeV3SnapshotToLiveFloor } from "../src/routes/autocast.ts";
import { ensureTenantSpace } from "../src/tenant/vault.ts";
import { createTestD1 } from "./d1-mock.ts";
import { makeEnv } from "./helpers.ts";

describe("AutoCast V3 ViewModel v2 Wire Contract (authoritative thin consumer)", () => {
  it("obeys backend view_model v2 over conflicting legacy raw snapshot fields", async () => {
    const raw: Record<string, unknown> = {
      schema: "opl.autocast.dashboard_snapshot.v3",
      schema_version: "3.1.0",
      generated_at: "2026-12-26T12:00:00Z",
      window_min: 60,
      invariants_ok: true,
      health: {
        state: "operational",
        headline: "legacy headline",
        subheadline: "legacy sub",
        reasons: [],
      },
      alerts: [
        { code: "quarantined_episodes", level: "warn", title: "隔离告警", detail: "legacy alert" },
      ],
      conservation_check: {
        total_active: 100,
        aligned_count: 10,
        vault_pending_count: 80,
        live_pending_count: 10,
        quarantined_count: 0,
        blocked_compliance_count: 0,
        sum_partitions: 100,
        zero_duplicate_active_leases: true,
        ok: true,
      },
      queue_depth: { vault_pending: 80, live_pending: 10, active_leases: 0, quarantined: 0 },
      accounts: {
        "demo-creator": {
          account_id: "demo-creator",
          total_active: 100,
          aligned_count: 10,
          vault_pending_count: 80,
          live_pending_count: 10,
          quarantined_count: 0,
          blocked_compliance_count: 0,
          conservation_ok: true,
          action_breakdown: { build_audio: 80, publish_new: 10 },
        },
      },
      throughput: { window_min: 60, committed_stages: 0, published_acks: 0, ep_per_hour: 0, by_action: {} },
      quarantined_top: [],
      nodes: [
        { node_id: "NODE-01", role: "render-worker+tts-worker", status: "online", slots: { render_busy: 0, render_total: 2, tts_busy: 0, tts_total: 1 } },
        { node_id: "PUB-03", role: "publisher", status: "online", slots: { publish_profiles: 2 } },
      ],
      view_model: {
        version: 2,
        overall_state: "degraded",
        runner_state: "running",
        headline: "权威状态文案",
        headline_en: "Authoritative headline",
        subheadline: "权威副标题",
        subheadline_en: "Authoritative subheadline",
        health_reasons: ["authoritative_reason"],
        suppress_auto_healing_quarantine_alert: true,
        action_totals: {
          build_audio: 3,
          build_srt: 0,
          build_video: 2,
          build_cover: 1,
          publish_new: 9,
          swap_video: 4,
          swap_cover: 1,
          swap_copy: 0,
          swap_carousel: 0,
          republish_deleted: 0,
          swap_total: 5,
          vault_pending_total: 6,
          live_pending_total: 14,
        },
        conservation: {
          total_active: 50,
          aligned: 29,
          vault_pending: 6,
          live_pending: 14,
          quarantined: 1,
          blocked_compliance: 0,
          sum_partitions: 50,
          sealed_ready: 43,
          live_published: 34,
          blocked_total: 1,
          quarantine_auto_healing: true,
          ok: true,
        },
        stage_summary: {
          audio: { queued: 3, active: 2, completed_window: 7, capacity: 4, bottleneck: true, bottleneck_kind: "slow", avg_duration_sec: 11.2, avg_rtf: 0.42 },
          srt: { queued: 0, active: 0, completed_window: 5, capacity: 4, bottleneck: false, bottleneck_kind: null },
          video: { queued: 2, active: 1, completed_window: 4, capacity: 4, bottleneck: false, bottleneck_kind: null, avg_duration_sec: 28.5, avg_rtf: 0.9 },
          cover: { queued: 1, active: 0, completed_window: 3, capacity: 4, bottleneck: false, bottleneck_kind: null },
          publish: { queued: 14, active: 1, completed_window: 12, capacity: 2, bottleneck: true, bottleneck_kind: "error", avg_duration_sec: 19.0 },
        },
        account_pools: {
          "demo-creator": {
            vault_state: "cooldown",
            vault_workers: 0,
            vault_completed: 43,
            vault_total: 50,
            vault_stage_id: "audio",
            swap_state: "running",
            swap_workers: 1,
            swap_completed: 29,
            swap_total: 34,
            swap_remaining: 5,
          },
        },
        fleet_summary: {
          online_compute_nodes: 2,
          total_compute_nodes: 3,
          busy_render_slots: 1,
          total_render_slots: 6,
          busy_voice_slots: 2,
          total_voice_slots: 4,
          publisher_online: true,
          active_work_count: 4,
        },
      },
    };

    const norm = normalizeV3SnapshotToLiveFloor(raw, "2026-12-26T12:00:05Z");
    expect(norm).not.toBeNull();
    expect(norm!.activeWorkCount).toBe(4);
    expect(norm!.workloads.remake.total).toBe(50);
    expect(norm!.workloads.remake.completed).toBe(43);
    expect(norm!.workloads.remake.remaining).toBe(6);
    expect(norm!.workloads.remake.quarantined).toBe(1);
    expect(norm!.workloads.remake.quarantineAutoHealing).toBe(true);
    expect(norm!.workloads.newProd.completed).toBe(29);
    expect(norm!.workloads.newProd.breakdown?.livePublished).toBe(34);
    expect(norm!.workloads.newProd.breakdown?.blocked).toBe(1);
    expect(norm!.workloads.inPlaceUpdate.readyOnVault).toBe(5);
    expect(norm!.workloads.newPublish.totalQueued).toBe(9);
    expect((norm!.alerts ?? []).some((a) => a.id === "quarantined_episodes")).toBe(false);

    const audioStage = norm!.stages.find((s) => s.id === "audio")!;
    expect(audioStage.activeCount).toBe(2);
    expect(audioStage.queuedCount).toBe(3);
    expect(audioStage.completedToday).toBe(7);
    expect(audioStage.capacitySlots).toBe(4);
    expect(audioStage.bottleneckKind).toBe("slow");
    const pubStage = norm!.stages.find((s) => s.id === "publish")!;
    expect(pubStage.bottleneckKind).toBe("error");
    expect(pubStage.queuedCount).toBe(14);

    const vaultPool = norm!.workerPools.find((p) => p.poolId === "demo-creator-vault")!;
    expect(vaultPool.state).toBe("cooldown");
    expect(vaultPool.completedCount).toBe(43);
    expect(vaultPool.totalCount).toBe(50);
    const swapPool = norm!.workerPools.find((p) => p.poolId === "demo-creator-swap")!;
    expect(swapPool.state).toBe("running");
    expect(swapPool.workers).toBe(1);
    expect(swapPool.totalCount).toBe(34);

    const db = createTestD1();
    const env = makeEnv(db, { TENANT_VAULT_KEY: "test-vm2-vault-key-32-bytes-long!" });
    const nowMs = Date.parse("2026-12-26T12:00:05Z");
    const space = await ensureTenantSpace(env, { tenantSub: "88", tenantEmail: "vm2@example.org" }, "2026-12-26T12:00:00Z");
    await ingestRawAutoCastLiveFloorSnapshot(env, raw, nowMs, { tenantSub: "88", tenantEmail: "vm2@example.org", space });
    const view = await buildAutoCastView(env, nowMs, { sub: "88", email: "vm2@example.org" });
    expect(view?.overallState).toBe("degraded");
    expect(view?.headline).toBe("权威状态文案");
    expect(view?.headlineEn).toBe("Authoritative headline");
    expect(view?.funnel.plannedEpisodes).toBe(50);
    expect(view?.funnel.sealedEpisodes).toBe(43);
    expect(view?.funnel.liveAlignedEpisodes).toBe(29);
    expect(view?.funnel.liveTotalEpisodes).toBe(34);
    expect(view?.v3Lanes?.workshop?.activeNodes).toBe(2);
    expect(view?.v3Lanes?.workshop?.totalNodes).toBe(3);
    expect(view?.v3Lanes?.workshop?.busyVoiceSlots).toBe(2);
    expect(view?.v3Lanes?.workshop?.totalVoiceSlots).toBe(4);
    expect(view?.v3Lanes?.workshop?.busyRenderSlots).toBe(1);
    expect(view?.v3Lanes?.workshop?.totalRenderSlots).toBe(6);
  });
});
