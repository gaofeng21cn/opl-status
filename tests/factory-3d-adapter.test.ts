import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { adaptSnapshotToFactory, computeFlowSpeed } from "../factory-3d/src/data/adapter.ts";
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
});
