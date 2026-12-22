import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { adaptSnapshotToFactory, computeFlowSpeed } from "../factory-3d/src/data/adapter.ts";
import { DEMO_BASE_SNAPSHOT } from "../factory-3d/src/data/fallbackSnapshot.ts";
import { SCENE_PRESETS } from "../factory-3d/src/data/presets.ts";
import { tryServeFactory3dNodeAsset } from "../src/node/server.ts";
import { securityHeaders } from "../src/routes/http.ts";

describe("AutoCast 3D Workshop adapter & static asset routing", () => {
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

    // WHATWG URL normalizes raw %2e%2e segments before reaching the handler (safe null),
    // while encoded backslash or nested traversal patterns are explicitly rejected with 403.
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
