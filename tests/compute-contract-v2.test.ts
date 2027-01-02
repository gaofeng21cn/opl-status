import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { mergeCollectorSnapshots } from "../src/routes/home-infra.ts";
import { sanitizeHomeInfraViewForSharedSpace } from "../src/tenant/shared-spaces.ts";
import type { HomeInfraPayload, HomeInfraView } from "../src/types.ts";
import { renderClusterCoordinationSection, renderStoragePoolsSection } from "../web/home-infra/panels.ts";
import { setUiLocale } from "../web/shared/i18n.ts";

describe("Compute Snapshot Contract v2 alignment", () => {
  it("preserves federated 2D hostUsage, merges ownerDetails[], and computes per-domain worst freshness", () => {
    const nowMs = Date.parse("2026-12-22T06:00:00Z");
    const colA: HomeInfraPayload = {
      schemaVersion: 2,
      collectorHost: "probe-a.example.test",
      collectedAt: "2026-12-22T05:59:00Z",
      domains: {
        compute: { collectedAt: "2026-12-22T05:59:00Z", status: "ok", staleAfterSec: 600 },
        storage: { collectedAt: "2026-12-22T05:58:00Z", status: "ok", staleAfterSec: 1800 },
      },
      hardwareGroups: [
        { id: "hw-accel", displayName: "Accelerator Pool", kind: "accelerator", nodeIds: ["gpu-node-01"] },
      ],
      localNodes: [
        { id: "gpu-node-01", name: "GPU-01", category: "pve", ip: "192.0.2.11", ok: true, state: "operational", summary: "OK" },
      ],
      sites: [],
      backups: [],
      nodes: [
        {
          id: "gpu-node-01",
          nodeId: "gpu-node-01",
          hostName: "gpu-node-01",
          displayName: "GPU-01",
          roleLabel: "8x GPU",
          ip: "192.0.2.11",
          sshCommand: "ssh 192.0.2.11",
          serviceSummary: "API 192.0.2.11:8001",
          ok: true,
          state: "operational",
          cpuCoresTotal: 64,
          cpuUtilPct1m: 25,
          load1: 16,
          load5: 12,
          load15: 10,
          memAvailMib: 196608,
          memTotalMib: 262144,
          diskUsedPct: 30,
          gpus: [
            {
              index: 0,
              name: "Example-GPU-80G",
              vendor: "nvidia",
              state: "active",
              utilPct: 82,
              vramUsedMib: 40960,
              vramTotalMib: 81920,
              ownerDetails: [{ userId: "alice", displayName: "Alice", vramMib: 40960, source: "cgroup_v2" }],
            },
          ],
        },
        {
          id: "gpu-node-03",
          nodeId: "gpu-node-03",
          hostName: "gpu-node-03",
          displayName: "GPU-03",
          roleLabel: "4x GPU",
          ip: "192.0.2.13",
          ok: true,
          state: "operational",
          cpuCoresTotal: 32,
          cpuUtilPct1m: 10,
          load1: 3,
          load5: 2,
          load15: 2,
          memAvailMib: 98304,
          memTotalMib: 131072,
          diskUsedPct: 22,
        },
      ],
      storageVolumes: [
        {
          id: "vol-primary",
          mount: "/mnt/pool-primary",
          usedGib: 20480,
          totalGib: 102400,
          usedPct: 20,
          sharedKey: "shared:pool-primary",
          poolRole: "ai_primary",
          shortTitle: "Pool Primary",
          fullTitle: "Pool Primary (100.0 TiB)",
          capacityLabel: "100.0 TiB",
          healthTag: "scrub:active",
        },
      ],
      userResources: [
        {
          userId: "alice",
          displayName: "Alice",
          user: "Alice · alice",
          cpuCoresUsed: 16,
          cpuPct: 1600,
          memUsedGib: 48,
          aiCardCount: 1,
          aiVramUsedGib: 40,
          storageUsedGib: 512,
          procCount: 6,
          activeHosts: ["gpu-node-01"],
          hostUsage: {
            "gpu-node-01": {
              cpuCores: 16,
              memGib: 48,
              gpuCards: 1,
              gpuVramMib: 40960,
              procCount: 6,
              topCommand: "python3",
              source: "cgroup_v2",
            },
          },
        },
      ],
    };

    const colB: HomeInfraPayload = {
      schemaVersion: 2,
      collectorHost: "probe-b.example.test",
      collectedAt: "2026-12-22T05:59:30Z",
      domains: {
        compute: { collectedAt: "2026-12-22T05:59:30Z", status: "ok", staleAfterSec: 600 },
        storage: { collectedAt: "2026-12-22T05:45:00Z", status: "degraded", staleAfterSec: 1800, error: "quota lag" },
      },
      hardwareGroups: [
        { id: "hw-accel", displayName: "Accelerator Pool", kind: "accelerator", nodeIds: ["gpu-node-01", "cpu-node-02"] },
      ],
      localNodes: [
        { id: "cpu-node-02", name: "CPU-02", category: "pve", ip: "192.0.2.12", ok: true, state: "operational", summary: "OK" },
      ],
      sites: [],
      backups: [],
      nodes: [
        {
          id: "gpu-node-01",
          nodeId: "gpu-node-01",
          hostName: "gpu-node-01",
          displayName: "GPU-01",
          roleLabel: "8x GPU",
          ip: "192.0.2.11",
          ok: true,
          state: "operational",
          cpuCoresTotal: 64,
          cpuUtilPct1m: 26,
          load1: 16,
          load5: 12,
          load15: 10,
          memAvailMib: 196608,
          memTotalMib: 262144,
          diskUsedPct: 30,
          gpus: [
            {
              index: 0,
              name: "Example-GPU-80G",
              vendor: "nvidia",
              state: "active",
              utilPct: 84,
              vramUsedMib: 49152,
              vramTotalMib: 81920,
              ownerDetails: [{ userId: "bob", displayName: "Bob", vramMib: 8192, source: "slurm", jobId: "901" }],
            },
          ],
        },
        {
          id: "cpu-node-02",
          nodeId: "cpu-node-02",
          hostName: "cpu-node-02",
          displayName: "CPU-02",
          roleLabel: "128C CPU",
          ip: "192.0.2.12",
          ok: true,
          state: "operational",
          cpuCoresTotal: 128,
          cpuUtilPct1m: 50,
          load1: 64,
          load5: 60,
          load15: 58,
          memAvailMib: 262144,
          memTotalMib: 524288,
          diskUsedPct: 20,
        },
      ],
      userResources: [
        {
          userId: "alice",
          displayName: "Alice",
          user: "Alice · alice",
          cpuCoresUsed: 32,
          cpuPct: 3200,
          memUsedGib: 64,
          aiCardCount: 0,
          aiVramUsedGib: 0,
          storageUsedGib: null,
          procCount: 12,
          activeHosts: ["cpu-node-02"],
          hostUsage: {
            "cpu-node-02": {
              cpuCores: 32,
              memGib: 64,
              gpuCards: 0,
              gpuVramMib: 0,
              procCount: 12,
              topCommand: "snakemake",
              source: "cgroup_v2",
            },
          },
        },
      ],
    };

    const merged = mergeCollectorSnapshots(
      {
        "probe-a": { collectorHost: "probe-a.example.test", receivedAt: "2026-12-22T05:59:05Z", payload: colA },
        "probe-b": { collectorHost: "probe-b.example.test", receivedAt: "2026-12-22T05:59:35Z", payload: colB },
      },
      10,
      nowMs,
    )!;

    expect(merged.schemaVersion).toBe(2);
    expect(merged.domains?.compute?.status).toBe("ok");
    expect(merged.domains?.storage?.status).toBe("degraded");
    expect(merged.domains?.storage?.collectedAt).toBe("2026-12-22T05:45:00Z");
    expect(merged.domains?.storage?.staleAfterSec).toBe(1800);
    expect(merged.domains?.storage?.error).toBe("quota lag");

    const alice = merged.userResources?.find((u) => u.userId === "alice");
    expect(alice?.cpuCoresUsed).toBe(48);
    expect(Object.keys(alice?.hostUsage ?? {}).sort()).toEqual(["cpu-node-02", "gpu-node-01"]);
    expect(alice?.hostUsage?.["gpu-node-01"]?.cpuCores).toBe(16);
    expect(alice?.hostUsage?.["cpu-node-02"]?.cpuCores).toBe(32);

    const gpu0 = merged.nodes?.find((n) => n.id === "gpu-node-01")?.gpus?.[0];
    expect(gpu0?.ownerDetails?.map((d) => d.userId).sort()).toEqual(["alice", "bob"]);

    // UI co-displays GPU + per-node CPU usage for Alice on gpu-node-01 (16.0核, not cluster-wide 48.0核) & domain staleness badge
    setUiLocale("zh-CN");
    const coordHtml = renderClusterCoordinationSection(merged, { isSharedCompute: true });
    expect(coordHtml).toContain("Alice · 1卡 40.0G (算力84%) + 16.0核/48G");
    const poolsHtml = renderStoragePoolsSection(merged, { isSharedCompute: true });
    expect(poolsHtml).toContain("存储部分降级");
    expect(poolsHtml).toContain("Pool Primary (100.0 TiB)");
    expect(poolsHtml).toContain("scrub:active");

    // Viewer IP redaction masks both nodes[] and legacy pveHosts[]
    const view: HomeInfraView = {
      tenantSub: "shared:demo",
      ownerEmail: "demo@example.test",
      staleThresholdMinutes: 10,
      staleMinutes: 0.5,
      isStale: false,
      overallState: "operational",
      snapshot: merged,
      history: [],
      deadman: { status: "idle", staleSince: null, lastAlertAt: null, lastRecoveryAt: null, recentEvents: [] },
    };
    const sanitized = sanitizeHomeInfraViewForSharedSpace(view, {
      slug: "demo",
      name: "Demo Cluster",
      description: "",
      visibilityMode: "all_authenticated",
      viewerDomains: [],
      hideIpForViewers: true,
      myRole: "viewer",
      canManage: false,
      canDelete: false,
      createdByEmail: "admin@example.test",
    });
    expect(sanitized.snapshot?.nodes?.[0]?.ip).toBe("已隐藏");
    expect(sanitized.snapshot?.nodes?.[0]?.sshCommand).toBeUndefined();
    expect(sanitized.snapshot?.pveHosts?.[0]?.ip).toBe("已隐藏");
    expect(sanitized.snapshot?.pveHosts?.[0]?.sshCommand).toBeUndefined();
  });

  it("maintains 100% v1 backward compatibility when schemaVersion is absent", () => {
    const nowMs = Date.parse("2026-12-22T06:00:00Z");
    const v1Payload: HomeInfraPayload = {
      collectorHost: "legacy-node.example.test",
      collectedAt: "2026-12-22T05:59:00Z",
      localNodes: [
        { id: "legacy-1", name: "Legacy 1", category: "pve", ip: "192.0.2.50", ok: true, state: "operational", summary: "OK" },
      ],
      sites: [],
      backups: [],
      pveHosts: [
        {
          id: "legacy-1",
          nodeId: "legacy-1",
          hostName: "legacy-1",
          displayName: "Legacy 1",
          roleLabel: "PVE",
          ip: "192.0.2.50",
          ok: true,
          state: "operational",
          load1: 1.2,
          load5: 1.0,
          load15: 0.8,
          memAvailMib: 8192,
          memTotalMib: 16384,
          diskUsedPct: 40,
        },
      ],
    };
    const merged = mergeCollectorSnapshots(
      { "legacy-node": { collectorHost: "legacy-node.example.test", receivedAt: "2026-12-22T05:59:10Z", payload: v1Payload } },
      10,
      nowMs,
    )!;
    expect(merged.schemaVersion).toBeUndefined();
    expect(merged.nodes).toBeUndefined();
    expect(merged.pveHosts?.[0]?.ip).toBe("192.0.2.50");
  });

  it("emits valid Contract v2 payload and parses Linux cgroup v2 slices with fallback in private-probe.py", () => {
    const probeScript = path.resolve(__dirname, "../agents/private-probe.py");
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "opl-probe-v2-"));
    try {
      // Create synthetic Linux cgroup v2 tree for unit verification
      const cgRoot = path.join(tmpDir, "sys/fs/cgroup");
      const uidSlice = path.join(cgRoot, "user.slice/user-1001.slice");
      fs.mkdirSync(uidSlice, { recursive: true });
      fs.writeFileSync(path.join(cgRoot, "cgroup.controllers"), "cpu memory pids\n");
      fs.writeFileSync(path.join(uidSlice, "cpu.stat"), "usage_usec 240000000\n");
      fs.writeFileSync(path.join(uidSlice, "memory.current"), String(4 * 1024 * 1024 * 1024) + "\n");
      fs.writeFileSync(path.join(uidSlice, "pids.current"), "5\n");
      const stateFile = path.join(tmpDir, "cg-state.json");
      fs.writeFileSync(
        stateFile,
        JSON.stringify({ ts: Date.now() / 1000 - 10, usageUsec: { "1001": 200000000 } }),
      );

      const pyCode = `
import importlib.util, json, os
from pathlib import Path
os.environ["PROBE_DISABLE_GPU"] = "1"
os.environ["PROBE_DISABLE_USER_STORAGE"] = "1"
spec = importlib.util.spec_from_file_location("private_probe", ${JSON.stringify(probeScript)})
mod = importlib.util.module_from_spec(spec)
spec.loader.exec_module(mod)
mod.ping_or_tcp_ms = lambda *a, **k: 0.4
mod.tcp_rtt_ms = lambda *a, **k: 8.5
mod.read_host_vitals = lambda *a, **k: {
    "cpuCount": 8,
    "cpuPct": 22.5,
    "load1": 1.2,
    "load5": 1.1,
    "load15": 1.0,
    "memTotalMib": 32768.0,
    "memAvailMib": 22937.6,
    "diskUsedPct": 42.0,
    "tempC": None,
    "uptimeSec": 86400,
    "gpus": [],
    "humanUsers": [],
    "homesByUser": {},
    "userProcStats": {},
    "userAiStats": {},
}
mod.collect_storage_volumes = lambda hostname, *a, **k: (
    [{
        "id": "vol-test-root",
        "mount": "/",
        "label": "系统根盘",
        "shortTitle": "系统根盘",
        "fullTitle": "系统根盘 (500 GiB)",
        "capacityLabel": "500 GiB",
        "healthTag": "",
        "onlineNodes": 1,
        "totalNodes": 1,
        "usedGib": 210.0,
        "totalGib": 500.0,
        "usedPct": 42.0,
        "hostName": hostname,
    }],
    {},
    False,
)
payload = mod.build_payload()
os.environ["PROBE_CGROUP_STATE_FILE"] = ${JSON.stringify(stateFile)}
mod.ROOT_FS = Path(${JSON.stringify(tmpDir)})
cg_stats = mod.collect_linux_cgroup_v2_user_stats({"researcher"}, {1001: "researcher"})
print(json.dumps({"payload": payload, "cg": cg_stats}))
`;
      const out = JSON.parse(execFileSync("python3", ["-c", pyCode], { encoding: "utf-8", timeout: 15000 }));
      expect(out.payload.schemaVersion).toBe(2);
      expect(out.payload.domains.compute.status).toBe("ok");
      expect(Array.isArray(out.payload.nodes)).toBe(true);
      expect(Array.isArray(out.payload.hardwareGroups)).toBe(true);
      expect(out.payload.storageVolumes[0].shortTitle).toBeTruthy();
      expect(out.cg.researcher.source).toBe("cgroup_v2");
      expect(out.cg.researcher.cpuPct).toBeGreaterThan(300);
      expect(out.cg.researcher.rssKib).toBe(4 * 1024 * 1024);

      // Verify zero-subprocess Linux /proc/net/route, /proc/<pid>/stat, and non-ZFS skip helpers
      const procRoot = path.join(tmpDir, "proc");
      fs.mkdirSync(path.join(procRoot, "net"), { recursive: true });
      fs.mkdirSync(path.join(procRoot, "4242"), { recursive: true });
      // 192.0.2.1 in little-endian hex is 010200C0; compute native endian in Python
      fs.writeFileSync(path.join(procRoot, "uptime"), "1000.0 500.0\n");
      fs.writeFileSync(
        path.join(procRoot, "4242/stat"),
        "4242 (py worker (v2)) S 1 1 1 0 -1 0 0 0 0 0 500 100 0 0 20 0 1 0 1000 0 2048 0\n",
      );
      const linuxPy = `
import importlib.util, json, socket, struct
from pathlib import Path
spec = importlib.util.spec_from_file_location("private_probe", ${JSON.stringify(probeScript)})
mod = importlib.util.module_from_spec(spec)
spec.loader.exec_module(mod)
mod.ROOT_FS = Path(${JSON.stringify(tmpDir)})
gw_hex = "%08X" % struct.unpack("=I", socket.inet_aton("192.0.2.1"))[0]
(mod.ROOT_FS / "proc" / "net" / "route").write_text(
    "Iface\\tDestination\\tGateway\\tFlags\\n"
    "eth0\\t00000000\\t%s\\t0003\\n" % gw_hex,
    encoding="utf-8",
)
gw = mod._read_linux_default_gateway()
rows = mod._read_linux_proc_entries({0: "root"})
# Ensure zfs subprocess is never called when mount table has no zfs mounts
called = []
mod.run_text_cmd = lambda *a, **k: (called.append(a), (0, "", ""))[1]
zfs_map = mod.read_zfs_dataset_used_map({"/": ("/dev/sda1", "ext4")})
print(json.dumps({"gw": gw, "rows": rows, "zfs_called": len(called), "zfs_map": zfs_map}))
`;
      const linuxOut = JSON.parse(execFileSync("python3", ["-c", linuxPy], { encoding: "utf-8", timeout: 15000 }));
      expect(linuxOut.gw).toBe("192.0.2.1");
      expect(linuxOut.rows).toHaveLength(1);
      expect(linuxOut.rows[0][1]).toBe(4242);
      expect(linuxOut.rows[0][4]).toBe("py worker (v2)");
      expect(linuxOut.rows[0][2]).toBeGreaterThan(0);
      expect(linuxOut.zfs_called).toBe(0);
      expect(linuxOut.zfs_map).toEqual({});
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("ingests and renders pure Contract v2 snapshots without retired v1 shell fields across modular panels", async () => {
    const { normalizeInboundHomeInfraPayload } = await import("../src/routes/home-infra.ts");
    const { renderClusterServicesStrip, renderClusterCoordinationSection: renderCoordDirect } = await import(
      "../web/home-infra/compute-coordination.ts"
    );
    const { renderStoragePoolsSection: renderStorageDirect } = await import("../web/home-infra/storage-pools.ts");
    const { renderUserResourcesSection: renderUsersDirect } = await import("../web/home-infra/user-resources.ts");
    const { renderOpsSplitSection } = await import("../web/home-infra/panels.ts");

    const fixturePath = path.resolve(__dirname, "./fixtures/compute-snapshot.v2.json");
    const pureV2 = JSON.parse(fs.readFileSync(fixturePath, "utf-8")) as Partial<HomeInfraPayload>;
    expect((pureV2 as Record<string, unknown>).pveHosts).toBeUndefined();
    expect((pureV2 as Record<string, unknown>).localNodes).toBeUndefined();
    expect((pureV2 as Record<string, unknown>).sites).toBeUndefined();

    const normalized = normalizeInboundHomeInfraPayload(pureV2);
    expect(normalized.schemaVersion).toBe(2);
    expect(normalized.localNodes.length).toBe(3);
    expect(normalized.sites[0]?.name).toBe("Example Shared Cluster");

    const nowMs = Date.parse("2026-12-22T06:00:10Z");
    const merged = mergeCollectorSnapshots(
      {
        "ctrl-01": {
          collectorHost: "ctrl-01.example.test",
          receivedAt: "2026-12-22T06:00:05Z",
          payload: pureV2 as HomeInfraPayload,
        },
      },
      10,
      nowMs,
    )!;
    expect(merged.derivedState).toBe("operational");
    expect(merged.nodes?.[0]?.cpuCoresTotal).toBe(64);
    expect(merged.nodes?.[0]?.memTotalMib).toBe(262144);
    expect(merged.nodes?.[0]?.gpus?.[0]?.vramUsedMib).toBe(32768);
    expect(merged.userResources?.[0]?.aiCardCount).toBe(1);

    setUiLocale("zh-CN");
    const svcHtml = renderClusterServicesStrip(merged, { isSharedCompute: true });
    expect(svcHtml).toContain("Slurm Scheduler HA");

    // Verify 10m sliding-window hold state ("hold") is honored even when instantaneous utilPct is 9.0% (> 5%)
    const coordHtml = renderCoordDirect(merged, { isSharedCompute: true });
    expect(coordHtml).toContain("Bob · 占1卡 32.0G (算力9%·可协调) + 8.0核/32G");

    const storageHtml = renderStorageDirect(merged, { isSharedCompute: true });
    expect(storageHtml).toContain("Primary Work Pool (500.0 TiB)");

    const usersHtml = renderUsersDirect(
      merged,
      { userSortBy: "ai", showAllUsers: false },
      { isSharedCompute: true },
    );
    expect(usersHtml).toContain("Bob");
    expect(usersHtml).toContain("32.0 GiB");

    const opsView: HomeInfraView = {
      tenantSub: "shared:demo",
      ownerEmail: "demo@example.test",
      staleThresholdMinutes: 10,
      staleMinutes: 0.1,
      isStale: false,
      overallState: "operational",
      snapshot: merged,
      history: [],
      deadman: { status: "ok", staleSince: null, lastAlertAt: null, lastRecoveryAt: null, recentEvents: [] },
    };
    const opsHtml = renderOpsSplitSection(opsView, merged, "2026-12-22T06:00:10Z", () => ["2026-12-22"]);
    expect(opsHtml).toContain("空闲 1/2 卡");
    expect(opsHtml).toContain("gpu-slot-tile is-hold");
    expect(opsHtml).toContain("Bob · 可协调");
  });

  it("exempts S4 sleeping hosts from degraded/outage state, cleanly separates /fleet Host Monitor from /home-infra Multi-Site Network, preserves deterministic sortOrder across sleep/wake, and renders 4-slot subgrid cards with zero CJK leaks in English", async () => {
    const { renderFleetMonitorPage, renderHomeInfraPage } = await import("../web/home-infra/index.ts");
    const { sortFleetHosts } = await import("../web/home-infra/fleet-monitor.ts");
    const { collectPrivateSpaceMenuItems } = await import("../web/shared/topbar-nav.ts");
    const { buildDateSeries } = await import("../web/shared/format.ts");

    const nowMs = Date.parse("2026-12-22T07:10:00Z");
    const netCollector: HomeInfraPayload = {
      collectorHost: "hv-collector-01",
      collectedAt: "2026-12-22T07:08:00Z",
      wan: {
        status: "online",
        downloadMbps: 860,
        uploadMbps: 95,
        latencyMs: 3.4,
        clients: 78,
        source: "UniFi",
      },
      localNodes: [
        {
          id: "home-gateway",
          name: "Core Gateway",
          category: "gateway",
          ip: "192.0.2.1",
          ok: true,
          state: "operational",
          summary: "UDM SE Online",
        },
        {
          id: "r76s-2",
          name: "PVE Host #2",
          category: "pve",
          ip: "192.0.2.201",
          ok: true,
          state: "operational",
          summary: "PVE Online",
        },
      ],
      sites: [
        {
          id: "site-home",
          name: "home",
          model: "UDM SE",
          connected: true,
          state: "operational",
          deviceTotal: 12,
          deviceOnline: 12,
          coreDevices: [],
          devices: [
            { name: "Core-GW", model: "UDM-SE", shortname: "UDMSE", ip: "192.0.2.1", status: "online" },
          ],
        },
        {
          id: "site-lab",
          name: "lab",
          model: "UCG Ultra",
          connected: true,
          state: "operational",
          deviceTotal: 4,
          deviceOnline: 4,
          coreDevices: [],
          devices: [
            { name: "Lab-GW", model: "UCG-Ultra", shortname: "UCGU", ip: "198.51.100.1", status: "online" },
          ],
        },
      ],
      backups: [
        { name: "Daily Snapshot", ok: true, ageHours: 2.0, detail: "Verified" },
      ],
      pveHosts: [
        {
          id: "home-hv-02",
          nodeId: "r76s-2",
          hostName: "pve-02",
          displayName: "PVE Host #2",
          displayNameEn: "PVE Host #2",
          roleLabel: "虚拟化宿主机",
          roleLabelEn: "Hypervisor Host",
          ip: "192.0.2.201",
          ok: true,
          state: "operational",
          cpuCoresTotal: 8,
          cpuUtilPct1m: 14,
          load1: 0.9,
          load5: 0.8,
          load15: 0.7,
          memAvailMib: 18432,
          memTotalMib: 32768,
          diskUsedPct: 38,
          guests: [{ vmid: "101", name: "haos", status: "running" }],
        },
      ],
    };

    const fleetCollector: HomeInfraPayload = {
      schemaVersion: 2,
      collectorHost: "fleet-hub-01",
      collectedAt: "2026-12-22T07:09:45Z",
      criticalNodeIds: ["ws-4090", "mini-m5"],
      localNodes: [],
      sites: [],
      backups: [],
      nodes: [
        {
          id: "mini-m5",
          nodeId: "mini-m5",
          sortOrder: 10,
          hostName: "mini-m5",
          displayName: "M5 Pro Workstation",
          displayNameEn: "M5 Pro Workstation",
          roleLabel: "主力开发与聚合中枢",
          roleLabelEn: "Flagship Dev & Telemetry Hub",
          chipModel: "Apple M5 Pro",
          osLabel: "macOS 26",
          ip: "192.0.2.10",
          ok: true,
          state: "operational",
          powerState: "online",
          remoteUrl: "https://desk.example.test/",
          remoteLabel: "远控桌面",
          remoteLabelEn: "Remote Desk",
          memoryPressure: "normal",
          cpuCoresTotal: 14,
          cpuUtilPct1m: 18.5,
          load1: 2.4,
          load5: 2.1,
          load15: 1.9,
          memAvailMib: 28672,
          memTotalMib: 65536,
          diskUsedPct: 54,
          diskFreeGib: 880,
          diskTotalGib: 1907,
          netRxMbps: 42.6,
          netTxMbps: 11.8,
          netIface: "en0",
          activeSessions: 2,
          agentTps: 68.4,
          uptimeSec: 432000,
          gpus: [
            {
              index: 0,
              name: "Apple M5 Pro (20-Core GPU)",
              vendor: "apple",
              utilPct: 22,
              vramUsedMib: 12288,
              vramTotalMib: 65536,
              memoryPressure: "normal",
            },
          ],
        },
        {
          id: "ws-3090",
          nodeId: "ws-3090",
          sortOrder: 30,
          hostName: "ws-3090",
          displayName: "RTX 3090 Node",
          displayNameEn: "RTX 3090 Node",
          roleLabel: "按需 GPU 渲染与游戏主机",
          roleLabelEn: "On-Demand GPU & Gaming Node",
          chipModel: "Intel Core i9-12900",
          osLabel: "Win11 + WSL2",
          ip: "192.0.2.65",
          sshCommand: "ssh ws-3090",
          ok: true,
          state: "operational",
          powerState: "online",
          remoteUrl: "https://desk.example.test/",
          cpuCoresTotal: 24,
          cpuUtilPct1m: 15,
          load1: 1.8,
          load5: 1.4,
          load15: 1.1,
          memAvailMib: 45056,
          memTotalMib: 65536,
          diskUsedPct: 71,
          diskFreeGib: 1068,
          diskTotalGib: 3725,
          netRxMbps: 18.2,
          netTxMbps: 6.4,
          netIface: "eth0",
          uptimeSec: 86400,
          gpus: [
            {
              index: 0,
              name: "NVIDIA GeForce RTX 3090",
              vendor: "nvidia",
              utilPct: 34,
              vramUsedMib: 6144,
              vramTotalMib: 24576,
              tempC: 48,
              powerW: 118,
              powerLimitW: 275,
              fanPct: 46,
            },
          ],
        },
        {
          id: "ws-4090",
          nodeId: "ws-4090",
          sortOrder: 20,
          hostName: "ws-4090",
          displayName: "RTX 4090 Workstation",
          displayNameEn: "RTX 4090 Workstation",
          roleLabel: "主力 GPU 算力工作站",
          roleLabelEn: "Primary GPU Workstation",
          chipModel: "Intel Core i9-13900K",
          osLabel: "Win11 + WSL2",
          ip: "192.0.2.191",
          ok: false,
          state: "outage",
          powerState: "sleeping",
          sleepingSince: "2026-12-22T05:10:00Z",
          wakeCapable: true,
          wakeHint: "空闲 45 分钟自动 S4 休眠；发送 WOL 魔术包约 35–45 秒恢复在线。",
          wakeHintEn: "Auto S4 hibernation after 45m idle; send WOL magic packet (~35-45s recovery).",
          remoteUrl: "javascript:alert(1)",
          cpuCoresTotal: 24,
          load1: 0,
          load5: 0,
          load15: 0,
          memAvailMib: 65536,
          memTotalMib: 65536,
          diskUsedPct: 42,
          diskFreeGib: 1311,
          diskTotalGib: 2260,
          gpus: [
            {
              index: 0,
              name: "NVIDIA GeForce RTX 4090",
              vendor: "nvidia",
              vramTotalMib: 24576,
              powerLimitW: 360,
            },
          ],
        },
      ],
    };

    const merged = mergeCollectorSnapshots(
      {
        "hv-collector-01": {
          collectorHost: "hv-collector-01",
          receivedAt: "2026-12-22T07:08:02Z",
          payload: netCollector,
        },
        "fleet-hub-01": {
          collectorHost: "fleet-hub-01",
          receivedAt: "2026-12-22T07:09:46Z",
          payload: fleetCollector,
        },
      },
      15,
      nowMs,
    )!;

    // 1. S4 sleeping host does NOT trigger degraded or outage even when listed in criticalNodeIds
    expect(merged.derivedState).toBe("operational");
    // 2. WAN uplink metrics & real UniFi client count from hv-collector-01 are preserved across 45s fleet pushes
    expect(merged.wan?.downloadMbps).toBe(860);
    expect(merged.wan?.clients).toBe(78);
    expect(merged.sites.length).toBe(2);
    // 3. Unsafe javascript: remoteUrl is stripped while valid https:// remoteUrl is preserved
    const ws4090 = merged.nodes?.find((n) => n.id === "ws-4090");
    const miniM5 = merged.nodes?.find((n) => n.id === "mini-m5");
    expect(ws4090?.powerState).toBe("sleeping");
    expect(ws4090?.remoteUrl).toBeUndefined();
    expect(miniM5?.remoteUrl).toBe("https://desk.example.test/");

    // 4. Deterministic spatial ordering: sleeping ws-4090 (sortOrder 20) stays BEFORE online ws-3090 (sortOrder 30) and federated PVE (110)
    const sortedIds = sortFleetHosts(merged.nodes!).map((n) => n.id);
    expect(sortedIds).toEqual(["mini-m5", "ws-4090", "ws-3090", "home-hv-02"]);

    // 5. Shared space viewer IP redaction also strips remoteUrl
    const redacted = sanitizeHomeInfraViewForSharedSpace(
      {
        ownerEmail: "owner@example.test",
        overallState: "operational",
        staleThresholdMinutes: 15,
        staleMinutes: 0.2,
        isStale: false,
        snapshot: merged,
        history: [],
        deadman: { status: "ok", staleSince: null, lastAlertAt: null, lastRecoveryAt: null, recentEvents: [] },
      },
      {
        slug: "demo-fleet",
        name: "Demo Fleet",
        description: "",
        visibilityMode: "all_authenticated",
        viewerDomains: [],
        hideIpForViewers: true,
        myRole: "viewer",
        canManage: false,
        canDelete: false,
        createdByEmail: "owner@example.test",
      },
    );
    expect(redacted.snapshot?.nodes?.find((n) => n.id === "mini-m5")?.remoteUrl).toBeUndefined();

    // 6. Verify split Private Space menu items (/fleet + /home-infra) and isolated page renders in zh-CN & en
    const { vi } = await import("vitest");
    vi.stubGlobal("document", {
      title: "",
      cookie: "",
      documentElement: { lang: "zh-CN", dataset: {} },
      getElementById: () => null,
    });
    vi.stubGlobal("CSS", { escape: (s: string) => s });

    try {
      const personalView: HomeInfraView = {
        ownerEmail: "owner@example.test",
        overallState: merged.derivedState,
        staleThresholdMinutes: 15,
        staleMinutes: 0.2,
        isStale: false,
        snapshot: merged,
        history: [],
        deadman: { status: "ok", staleSince: null, lastAlertAt: null, lastRecoveryAt: null, recentEvents: [] },
      };

      setUiLocale("zh-CN");
      const navItems = collectPrivateSpaceMenuItems(
        {
          authenticated: true,
          overallState: "operational",
          generatedAt: "2026-12-22T07:10:00Z",
          windowDays: 30,
          services: [],
          regions: [],
          incidents: [],
          auth: { loginUrl: "/auth/login", providerName: "OIDC" },
          homeInfra: personalView,
        },
        "fleet",
      );
      expect(navItems.map((it) => it.href)).toEqual(["/fleet", "/home-infra"]);
      expect(navItems[0]?.badge).toBe("4/4");
      expect(navItems[1]?.badge).toBe("16/16");

      const fleetRoot = {
        innerHTML: "",
        querySelector: () => null,
        querySelectorAll: () => [],
      } as unknown as HTMLElement;
      const netRoot = {
        innerHTML: "",
        querySelector: () => null,
        querySelectorAll: () => [],
      } as unknown as HTMLElement;

      const pageState = {
        activeTab: "multi-site",
        tabOrder: [],
        tabReorderMode: false,
        selectedNodeId: null,
        expandedGroups: new Set<string>(),
        layoutMode: "auto" as const,
        inspectorOpen: false,
        fullscreen: false,
        zoom: "fit" as const,
        domainFilter: "all" as const,
        fleetHostFilter: "all" as const,
        showFriendDevices: false,
        showTenantAccess: false,
        newTokenPlaintext: null,
        notice: "",
      };

      // /fleet page: dedicated Fleet Host Monitor with 4-slot subgrid structure, zero network topology SVG
      renderFleetMonitorPage(
        fleetRoot,
        { generatedAt: "2026-12-22T07:10:00Z", homeInfra: personalView },
        pageState,
        { onStateChange: () => {}, onTestAlert: async () => {}, onNavigatePrivateView: () => {} },
      );
      expect(fleetRoot.innerHTML).toContain("全舰队主机实时监控");
      expect(fleetRoot.innerHTML).toContain("S4 休眠 · 免告警");
      expect(fleetRoot.innerHTML).toContain("118 / 275W");
      expect(fleetRoot.innerHTML).toContain("风扇 46%");
      expect(fleetRoot.innerHTML).toContain("https://desk.example.test/");
      expect(fleetRoot.innerHTML).toContain("家庭与多站点网络 →");
      expect(fleetRoot.innerHTML).not.toContain("topo-canvas-scroll");
      // Every single card has all 4 uniform subgrid slots
      expect((fleetRoot.innerHTML.match(/class="fleet-slot-head"/g) ?? []).length).toBe(4);
      expect((fleetRoot.innerHTML.match(/class="fleet-slot-accel"/g) ?? []).length).toBe(4);
      expect((fleetRoot.innerHTML.match(/class="fleet-slot-vitals"/g) ?? []).length).toBe(4);
      expect((fleetRoot.innerHTML.match(/class="fleet-slot-foot/g) ?? []).length).toBe(4);

      // /home-infra page: dedicated Home & Multi-Site Network, zero fleet-monitor-section or personal workstation rows
      renderHomeInfraPage(
        netRoot,
        { generatedAt: "2026-12-22T07:10:00Z", homeInfra: personalView },
        pageState,
        buildDateSeries,
        { onStateChange: () => {}, onTestAlert: async () => {}, onNavigatePrivateView: () => {} },
      );
      expect(netRoot.innerHTML).toContain("家庭与多站点网络");
      expect(netRoot.innerHTML).toContain("全舰队主机负载 →");
      expect(netRoot.innerHTML).toContain("topo-canvas-scroll");
      expect(netRoot.innerHTML).not.toContain("fleet-monitor-section");
      expect(netRoot.innerHTML).not.toContain("RTX 3090 Node");

      // English mode: 0 CJK leaks across BOTH /fleet and /home-infra
      vi.stubGlobal("document", {
        title: "",
        cookie: "opl_lang=en",
        documentElement: { lang: "en", dataset: { lang: "en" } },
        getElementById: () => null,
      });
      setUiLocale("en");
      renderFleetMonitorPage(
        fleetRoot,
        { generatedAt: "2026-12-22T07:10:00Z", homeInfra: personalView },
        pageState,
        { onStateChange: () => {}, onTestAlert: async () => {}, onNavigatePrivateView: () => {} },
      );
      expect(fleetRoot.innerHTML).toContain("Fleet Real-Time Host Monitor");
      expect(fleetRoot.innerHTML).toContain("S4 Sleeping · No Alert");
      expect(fleetRoot.innerHTML).toContain("Fan 46%");
      expect(fleetRoot.innerHTML).toContain("Remote Desk");
      expect(fleetRoot.innerHTML).not.toMatch(/[\u4e00-\u9fff]/);

      renderHomeInfraPage(
        netRoot,
        { generatedAt: "2026-12-22T07:10:00Z", homeInfra: personalView },
        pageState,
        buildDateSeries,
        { onStateChange: () => {}, onTestAlert: async () => {}, onNavigatePrivateView: () => {} },
      );
      expect(netRoot.innerHTML).toContain("Home &amp; Multi-Site Network");
      expect(netRoot.innerHTML).toContain("Fleet Host Monitor →");
      expect(netRoot.innerHTML).not.toMatch(/[\u4e00-\u9fff]/);
    } finally {
      setUiLocale("zh-CN");
      vi.unstubAllGlobals();
    }

    // 7. Verify unexpected always-on offline fault triggers degraded/outage properly
    const offlinePayload: HomeInfraPayload = {
      ...fleetCollector,
      nodes: fleetCollector.nodes!.map((n) =>
        n.id === "mini-m5" ? { ...n, ok: false, state: "outage", powerState: "offline" } : n,
      ),
    };
    const faultMerged = mergeCollectorSnapshots(
      {
        "fleet-hub-01": {
          collectorHost: "fleet-hub-01",
          receivedAt: "2026-12-22T07:09:50Z",
          payload: offlinePayload,
        },
      },
      15,
      nowMs,
    )!;
    expect(faultMerged.derivedState).toBe("outage");
  });
});
