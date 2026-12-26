import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  adaptSnapshotToFactory,
  computeFlowSpeed,
  normalizeFactoryStageId,
} from "../factory-3d/src/data/adapter.ts";
import { DEMO_BASE_SNAPSHOT } from "../factory-3d/src/data/fallbackSnapshot.ts";
import { SCENE_PRESETS } from "../factory-3d/src/data/presets.ts";
import {
  CONVEYOR_TOTAL_LENGTH,
  STATION_LAYOUTS,
  STATION_PROCESS_STOPS,
  sampleConveyorPoint,
} from "../factory-3d/src/scene/layout.ts";
import { tryServeFactory3dNodeAsset } from "../src/node/server.ts";
import { securityHeaders } from "../src/routes/http.ts";

describe("AutoCast 3D Workshop adapter, spline conveyor & static asset routing", () => {
  const tempDirs: string[] = [];

  afterEach(() => {
    for (const dir of tempDirs.splice(0)) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("produces 8 ordered stages across preprod and production phases with flowSpeed <= 1.75x", () => {
    const vm = adaptSnapshotToFactory(DEMO_BASE_SNAPSHOT, { sourceLabel: "测试" });
    expect(vm.stages).toHaveLength(8);
    expect(vm.stages.map((s) => s.step)).toEqual([1, 2, 3, 4, 5, 6, 7, 8]);
    expect(computeFlowSpeed("idle", 1)).toBe(0);
    expect(computeFlowSpeed("active", 99)).toBe(1.75);
    expect(vm.globalFlowSpeed).toBeLessThanOrEqual(1.75);

    const liveCanonicalSnap = JSON.parse(JSON.stringify(DEMO_BASE_SNAPSHOT));
    liveCanonicalSnap.nodes = [
      { node_id: "ws-m5", role: "state-hub+render-worker", status: "online", capabilities: ["tts", "render"], slots: { render_total: 3, tts_total: 1 } },
      { node_id: "ws-4090", role: "tts-worker+render-worker", status: "online", capabilities: ["tts", "render"], slots: { render_total: 2, tts_total: 2 } },
      { node_id: "pub-03", role: "publisher+render-worker", status: "online", capabilities: ["publisher", "render"], slots: { render_total: 2 } },
    ];
    const canonicalVm = adaptSnapshotToFactory(liveCanonicalSnap, { sourceLabel: "统一命名" });
    const renderNames = canonicalVm.stages[5]!.workstations.map((w) => w.name);
    expect(renderNames).toEqual(["Mac Mini M5 Pro", "WS-4090", "MacBook Pro Core i9"]);
  });

  it("does not misattribute recovered upstream build_srt retries to step 8 publish and preserves 3-account publish parity", () => {
    expect(normalizeFactoryStageId("build_srt")).toBe("srt");
    expect(normalizeFactoryStageId("swap_copy")).toBe("publish");
    expect(normalizeFactoryStageId("swap_carousel")).toBe("publish");
    expect(normalizeFactoryStageId("publish_new")).toBe("publish");

    const snap = JSON.parse(JSON.stringify(DEMO_BASE_SNAPSHOT));
    snap.health = { state: "operational", reasons: [] };
    snap.conservation_check = {
      total_active: 3091,
      aligned_count: 1955,
      vault_pending_count: 467,
      live_pending_count: 669,
      quarantined_count: 0,
      blocked_compliance_count: 0,
      ok: true,
    };
    snap.queue_depth = {
      vault_pending: 467,
      live_pending: 669,
      active_leases: 5,
      quarantined: 0,
    };
    snap.accounts = {
      "channel-a": {
        account_id: "channel-a",
        display_name: "频道 A",
        total_active: 1471,
        aligned_count: 1120,
        vault_pending_count: 210,
        live_pending_count: 141,
      },
      "channel-b": {
        account_id: "channel-b",
        display_name: "频道 B",
        total_active: 1120,
        aligned_count: 725,
        vault_pending_count: 187,
        live_pending_count: 208,
      },
      "channel-c": {
        account_id: "channel-c",
        display_name: "频道 C",
        total_active: 500,
        aligned_count: 110,
        vault_pending_count: 70,
        live_pending_count: 320,
      },
    };
    snap.nodes[0] = {
      node_id: "pub-03",
      role: "publisher+render-worker",
      status: "online",
      capabilities: ["publisher", "render"],
      slots: {
        publish_profiles: 3,
        publish_busy: 1,
        outbox_pending: 0,
        render_ok: true,
        render_busy: 0,
        render_total: 2,
        accounts_runtime: {
          "channel-a": { dispatch_state: "executing:swap_carousel:channel-a:s01:01", logged_in_verified: true },
          "channel-b": { dispatch_state: "idle", logged_in_verified: true },
          "channel-c": { dispatch_state: "idle", logged_in_verified: true },
        },
      },
    };
    snap.throughput.by_action = {
      build_audio: { committed: 56, failed: 0, quarantined: 0, unresolved_fail_episodes: 0 },
      build_srt: {
        committed: 54,
        failed: 10,
        quarantined: 0,
        last_failed_at: "2026-12-24T04:00:50Z",
        recovered_successes: 54,
        unresolved_fail_episodes: 0,
      },
      build_video: { committed: 51, failed: 0, quarantined: 0, unresolved_fail_episodes: 0 },
      swap_carousel: { committed: 0, failed: 0, published_ack: 41, unresolved_fail_episodes: 0 },
      swap_video: { committed: 0, failed: 0, published_ack: 9, unresolved_fail_episodes: 0 },
      publish_new: { committed: 0, failed: 0, published_ack: 1, unresolved_fail_episodes: 0 },
    };
    snap.throughput.live_publish = {
      ...snap.throughput.live_publish,
      real_acks_15m: 18,
      real_acks_60m: 51,
      rate_per_hour: 48.6,
      median_sec_per_item: 74,
      is_actively_syncing: true,
      eta_hours: 8.3,
      in_place_pending_count: 404,
      synced_count: 1955,
      total_count: 3091,
      pending_count: 669,
      last_ack_account_id: "channel-a",
    };
    snap.bottlenecks = [
      {
        code: "fail_build_srt",
        kind: "error",
        stage: "build_srt",
        level: "warn",
        title: "字幕时间轴对齐近 60 分钟失败 10 次",
        detail: "后续已连续成功 54 次",
      },
    ];

    const vm = adaptSnapshotToFactory(snap, { sourceLabel: "实况数据" });
    const srtStage = vm.stages[4]!;
    const publishStage = vm.stages[7]!;

    expect(publishStage.status).toBe("active");
    expect(srtStage.status).not.toBe("error");
    expect(vm.errorCount).toBe(0);
    expect(vm.isActivelySyncing).toBe(true);
    expect(vm.etaHours).toBe(8.3);
    expect(publishStage.workstations).toHaveLength(3);
    expect(publishStage.workstations.every((w) => w.role === "独立发布浏览器窗口")).toBe(true);
  });

  it("isolates genuine unresolved failures to their owning stage without cross-stage leakage", () => {
    const srtFailSnap = JSON.parse(JSON.stringify(DEMO_BASE_SNAPSHOT));
    srtFailSnap.throughput.by_action = {
      build_srt: { committed: 2, failed: 3, unresolved_fail_episodes: 1 },
      swap_video: { committed: 0, failed: 0, published_ack: 16, unresolved_fail_episodes: 0 },
    };
    const srtVm = adaptSnapshotToFactory(srtFailSnap, { sourceLabel: "SRT未恢复" });
    expect(srtVm.stages[4]!.status).toBe("error");
    expect(srtVm.stages[7]!.status).toBe("active");
    expect(srtVm.errorCount).toBeGreaterThan(0);

    const pubFailSnap = JSON.parse(JSON.stringify(DEMO_BASE_SNAPSHOT));
    pubFailSnap.throughput.by_action = {
      build_srt: { committed: 12, failed: 0, unresolved_fail_episodes: 0 },
      publish_new: { committed: 0, failed: 2, published_ack: 0, unresolved_fail_episodes: 2 },
    };
    const pubVm = adaptSnapshotToFactory(pubFailSnap, { sourceLabel: "发布未恢复" });
    expect(pubVm.stages[7]!.status).toBe("error");
    expect(pubVm.stages[4]!.status).not.toBe("error");
    expect(pubVm.isActivelySyncing).toBe(false);
    expect(pubVm.errorCount).toBeGreaterThan(0);
  });

  it("samples smooth Catmull-Rom conveyor curve with U-turn banking, compliance gate pass, and process dwell stops", () => {
    expect(CONVEYOR_TOTAL_LENGTH).toBeGreaterThan(28);
    expect(STATION_LAYOUTS).toHaveLength(8);

    const start = sampleConveyorPoint(0.01);
    expect(start.stageIndex).toBe(0);
    expect(Math.abs(start.bankAngle)).toBeLessThan(0.05);

    const gateMid = sampleConveyorPoint(0.495);
    expect(gateMid.nearGate).toBe(true);
    expect(gateMid.dwellFactor).toBeGreaterThan(0.8);
    // U-turn around x ≈ 8.35 exhibits non-zero inward centrifugal roll banking
    expect(Math.abs(gateMid.bankAngle)).toBeGreaterThan(0.02);
    expect(Math.abs(gateMid.bankAngle)).toBeLessThanOrEqual(0.201);

    const end = sampleConveyorPoint(0.98);
    expect(end.stageIndex).toBe(7);

    for (const stopT of STATION_PROCESS_STOPS) {
      const s = sampleConveyorPoint(stopT);
      expect(s.dwellFactor).toBeCloseTo(1, 3);
    }
  });

  it("ships all 17 CC0-harmonized & articulated diorama GLBs with baked COLOR_0 vertex AO and CC0 notices", () => {
    const modelsDir = path.resolve(import.meta.dirname, "../factory-3d/public/models");
    const cc0Dir = path.resolve(import.meta.dirname, "../factory-3d/assets-src/cc0");
    const noticesPath = path.resolve(import.meta.dirname, "../factory-3d/THIRD_PARTY_NOTICES.md");

    expect(fs.existsSync(noticesPath)).toBe(true);
    const noticesText = fs.readFileSync(noticesPath, "utf8");
    expect(noticesText).toContain("CC0-1.0");
    expect(noticesText).toContain("KayKit");
    expect(noticesText).toContain("Kenney");
    expect(fs.readdirSync(path.join(cc0Dir, "kaykit")).filter((f) => f.endsWith(".glb")).length).toBe(16);
    expect(fs.readdirSync(path.join(cc0Dir, "kenney")).filter((f) => f.endsWith(".glb")).length).toBe(9);

    const expectedModels = [
      "worker.glb",
      "papercut_theatre.glb",
      "gpu_tower.glb",
      "studio_mic.glb",
      "desk_lamp.glb",
      "bookshelf.glb",
      "publish_terminal.glb",
      "ledger_owl.glb",
      "xunxun_rabbit.glb",
      "research_desk.glb",
      "script_desk.glb",
      "craft_bench.glb",
      "audio_booth.glb",
      "srt_console.glb",
      "vault_nas_scanner.glb",
      "workshop_planter.glb",
      "compliance_gate.glb",
    ];
    for (const file of expectedModels) {
      const fullPath = path.join(modelsDir, file);
      expect(fs.existsSync(fullPath)).toBe(true);
      const buf = fs.readFileSync(fullPath);
      expect(buf.byteLength).toBeGreaterThan(15_000);
      expect(buf.subarray(0, 4).toString("utf8")).toBe("glTF");
      const jsonLen = buf.readUInt32LE(12);
      const gltf = JSON.parse(buf.subarray(20, 20 + jsonLen).toString("utf8")) as {
        images?: unknown[];
        meshes?: Array<{ primitives?: Array<{ attributes?: Record<string, number> }> }>;
      };
      expect(gltf.images ?? []).toHaveLength(0);
      const hasVertexAo = (gltf.meshes ?? []).some((me) =>
        (me.primitives ?? []).some((pr) => Boolean(pr.attributes && "COLOR_0" in pr.attributes)),
      );
      expect(hasVertexAo).toBe(true);
    }
  });

  it("keeps step 6 idle with flowSpeed 0 when render_busy=0 and vault_pending=0 even if historical bottleneck exists", () => {
    const snap = JSON.parse(JSON.stringify(DEMO_BASE_SNAPSHOT));
    snap.queue_depth.vault_pending = 0;
    snap.conservation_check.vault_pending_count = 0;
    snap.nodes = snap.nodes.map((n: { node_id: string; slots?: Record<string, unknown> }) => ({
      ...n,
      slots: { ...n.slots, render_busy: 0, tts_busy: 0 },
    }));
    snap.bottlenecks = [
      {
        code: "video_avg_slow",
        kind: "performance",
        stage: "build_video",
        level: "warn",
        title: "画面渲染封装平均耗时偏高（119.9s/集）",
        detail: "历史 60 分钟窗口均耗偏高",
      },
    ];

    const vm = adaptSnapshotToFactory(snap, { sourceLabel: "实况" });
    const videoStage = vm.stages[5]!;
    const audioStage = vm.stages[3]!;
    expect(videoStage.status).toBe("idle");
    expect(videoStage.busyness).toBe(0);
    expect(videoStage.flowSpeed).toBe(0);
    expect(videoStage.subMetric).toContain("当前已空闲");
    expect(audioStage.status).toBe("idle");
    expect(audioStage.flowSpeed).toBe(0);
    expect(vm.bottleneckNote).toBeNull();
  });

  it("marks step 6 busy only when active render or queued vault work exists alongside bottleneck", () => {
    const preset = SCENE_PRESETS.find((p) => p.id === "render_bottleneck")!;
    const vm = adaptSnapshotToFactory(preset.buildSnapshot(), { sourceLabel: preset.label });
    expect(vm.stages[5]?.status).toBe("busy");
    expect(vm.stages[5]?.flowSpeed).toBeGreaterThan(0);
    expect(vm.errorCount).toBe(0);
    expect(vm.bottleneckNote).toContain("渲染");
  });

  it("serves /autocast/3d redirect, GLB MIME type, and rejects path traversal", () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "opl-3d-test-"));
    tempDirs.push(tmp);
    const modelsDir = path.join(tmp, "autocast", "3d", "models");
    fs.mkdirSync(modelsDir, { recursive: true });
    fs.writeFileSync(path.join(tmp, "autocast", "3d", "index.html"), "<!doctype html><title>3D</title>");
    fs.writeFileSync(path.join(modelsDir, "worker.glb"), Buffer.from("glTF"));

    const redirect = tryServeFactory3dNodeAsset(new URL("https://status.example.com/autocast/3d?demo=1"), "GET", tmp);
    expect(redirect?.status).toBe(302);
    expect(redirect?.headers.get("Location")).toBe("/autocast/3d/?demo=1");

    const html = tryServeFactory3dNodeAsset(new URL("https://status.example.com/autocast/3d/"), "GET", tmp);
    expect(html?.status).toBe(200);
    expect(html?.headers.get("Content-Type")).toContain("text/html");
    expect(html?.headers.get("X-Frame-Options")).toBe("SAMEORIGIN");
    expect(html?.headers.get("Content-Security-Policy")).toContain("frame-ancestors 'self'");
    expect(html?.headers.get("Content-Security-Policy")).toContain("'wasm-unsafe-eval'");

    const rootHeaders = securityHeaders("text/html; charset=utf-8");
    expect(rootHeaders.get("X-Frame-Options")).toBe("DENY");
    expect(rootHeaders.get("Content-Security-Policy")).toContain("frame-ancestors 'none'");
    expect(rootHeaders.get("Content-Security-Policy")).not.toContain("wasm-unsafe-eval");

    const glb = tryServeFactory3dNodeAsset(
      new URL("https://status.example.com/autocast/3d/models/worker.glb"),
      "GET",
      tmp,
    );
    expect(glb?.status).toBe(200);
    expect(glb?.headers.get("Content-Type")).toBe("model/gltf-binary");
    expect(glb?.headers.get("Cache-Control")).toContain("immutable");

    const normalizedOut = tryServeFactory3dNodeAsset(
      new URL("https://status.example.com/autocast/3d/%2e%2e/%2e%2e/secret"),
      "GET",
      tmp,
    );
    expect(normalizedOut).toBeNull();

    const encodedTraversal = tryServeFactory3dNodeAsset(
      new URL("https://status.example.com/autocast/3d/models%5c..%5csecret"),
      "GET",
      tmp,
    );
    expect(encodedTraversal?.status).toBe(403);
  });

  it("attributes cover-stage quarantined episodes exclusively to step 7 cover without polluting step 6 video", () => {
    const snap = JSON.parse(JSON.stringify(DEMO_BASE_SNAPSHOT));
    snap.health = { state: "outage", reasons: ["quarantined_episodes"] };
    snap.conservation_check = {
      total_active: 3089,
      aligned_count: 2240,
      vault_pending_count: 0,
      live_pending_count: 846,
      quarantined_count: 3,
      blocked_compliance_count: 0,
      ok: true,
    };
    snap.queue_depth = {
      vault_pending: 0,
      live_pending: 846,
      active_leases: 1,
      quarantined: 3,
    };
    snap.active_leases = [];
    for (const node of snap.nodes) {
      if (node.slots) {
        node.slots.render_busy = 0;
        node.slots.tts_busy = 0;
      }
    }
    snap.throughput.by_action = {
      build_video: { committed: 30, failed: 0, quarantined: 0, unresolved_fail_episodes: 0 },
      build_cover: { committed: 4, failed: 8, quarantined: 4, unresolved_fail_episodes: 3 },
      swap_video: { committed: 0, failed: 0, published_ack: 49, unresolved_fail_episodes: 0 },
    };
    snap.quarantined_top = [
      { episode_key: "channel-b:s01:04_star_plates", stage: "cover", fail_count: 3 },
      { episode_key: "channel-b:s01:04_mine_tunnels", stage: "cover", fail_count: 3 },
      { episode_key: "channel-b:s02:01_window_tape", stage: "cover", fail_count: 3 },
    ];
    snap.quarantine_repair = {
      enabled: true,
      status: "running",
      in_flight: true,
      quarantined_active: 3,
      queued_count: 2,
      cooldown_retry_count: 1,
      exhausted_count: 0,
      repaired_total: 12,
    };
    snap.bottlenecks = [
      {
        code: "quarantined_episodes",
        kind: "error",
        level: "critical",
        title: "隔离区待复核 3 集",
        detail: "连续失败已隔离",
      },
    ];

    const vm = adaptSnapshotToFactory(snap, { sourceLabel: "封面隔离实况" });
    const videoStage = vm.stages[5]!;
    const coverStage = vm.stages[6]!;
    const publishStage = vm.stages[7]!;

    expect(videoStage.id).toBe("video");
    expect(videoStage.status).toBe("idle");
    expect(coverStage.id).toBe("cover");
    expect(coverStage.status).toBe("error");
    expect(coverStage.headlineMetric).toBe("隔离自愈中 3 集");
    expect(coverStage.doneCount).toBe(3086);
    const covQa = coverStage.workstations.find((w) => w.id === "cov-qa")!;
    expect(covQa.status).toBe("error");
    expect(covQa.detail).toBe("3 集隔离 · 自动修复中");
    expect(publishStage.status).not.toBe("error");
  });
});
