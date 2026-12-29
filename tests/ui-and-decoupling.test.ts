import { execFileSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { CAPABILITIES_CONFIG } from "../config/capabilities.config.ts";
import { INSTANCE_CONFIG } from "../config/instance.config.ts";
import type { HomeInfraStoredSnapshot, HomeInfraView } from "../src/types.ts";
import {
  renderClusterServicesStrip,
  renderOpsSplitSection,
  renderStoragePoolsSection,
  renderUserResourcesSection,
} from "../web/home-infra/panels.ts";
import type { HomeInfraPageState } from "../web/home-infra/types.ts";
import {
  estimateSvgTextWidth,
  renderTopologySvg,
  truncateSvgText,
} from "../web/shared/blueprint-topology.ts";
import { buildDateSeries, fmtRelativeSync, stateLabel } from "../web/shared/format.ts";
import { setUiLocale, toggleUiLocale, tr } from "../web/shared/i18n.ts";
import { buildTopbarNavHtml } from "../web/shared/topbar-nav.ts";
import type { StatusResponse } from "../web/shared/types.ts";
import { buildCloudTopologyGraph } from "../web/views/cloud-topology.ts";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

describe("3-Axis Decoupling, Bilingual UI Localization, CLI Init & Zero-Disclosure Scanner", () => {
  it("collapses multiple personal private dashboards into a single topbar menu entry in both zh-CN and en", () => {
    const authStatus: StatusResponse = {
      generatedAt: "2026-12-12T00:05:00Z",
      windowDays: 90,
      authenticated: true,
      isAdmin: true,
      canCreateSharedSpace: true,
      user: {
        sub: "user-owner",
        email: "owner@example.com",
        name: "Owner",
        role: "admin",
        isAdmin: true,
        notificationEmail: null,
        notificationEmailVerified: false,
        expiresAt: "2026-12-19T00:00:00Z",
      },
      overallState: "operational",
      auth: { providerName: "OIDC SSO", loginUrl: "/auth/login" },
      regions: [],
      services: [],
      incidents: [],
      sharedSpaces: [
        {
          slug: "lab-compute",
          name: "Lab Compute",
          description: "",
          visibilityMode: "internal_members",
          viewerDomains: [],
          hideIpForViewers: false,
          myRole: "admin",
          canManage: true,
          overallState: "operational",
          staleMinutes: 1,
          isStale: false,
        },
      ],
      homeInfra: {
        ownerEmail: "owner@example.com",
        overallState: "operational",
        staleMinutes: 1,
        staleThresholdMinutes: 15,
        isStale: false,
        snapshot: null,
        history: [],
        deadman: { status: "ok", staleSince: null, lastAlertAt: null, lastRecoveryAt: null, recentEvents: [] },
      },
      autoCast: {
        ownerEmail: "owner@example.com",
        overallState: "degraded",
        headline: "OK",
        subheadline: "OK",
        staleRunningMinutes: 20,
        prodSyncMinutes: 1,
        pubSyncMinutes: 1,
        production: null,
        publish: null,
        funnel: {
          totalSeries: 10,
          graduatedSeriesCount: 10,
          plannedEpisodes: 80,
          sealedEpisodes: 80,
          papercutSealedEpisodes: 80,
          papercutLiveEpisodes: 80,
          stagedPendingPublishEpisodes: 0,
          liveTotalEpisodes: 80,
          liveAlignedEpisodes: 80,
          liveOutdatedEpisodes: 0,
          localOnlyEpisodes: 0,
          planningSeriesCount: 0,
          planningEpisodesCount: 0,
        },
        reconciledSeries: [],
        upgradeCandidates: [],
        history: [],
        deadman: { status: "ok", reason: null, alertSince: null, lastAlertAt: null, lastRecoveryAt: null, recentEvents: [] },
      },
    };

    setUiLocale("zh-CN");
    const htmlStatusZh = buildTopbarNavHtml(authStatus, "status");
    expect(htmlStatusZh).toContain("data-private-menu-toggle");
    expect(htmlStatusZh).toContain("私人空间");
    expect(htmlStatusZh).toContain('nav-dot status-degraded');
    expect(htmlStatusZh).toContain("80/80");

    const htmlActiveAcZh = buildTopbarNavHtml(authStatus, "autocast", { privateMenuOpen: true });
    expect(htmlActiveAcZh).toContain("私人空间 · 内容矩阵");
    expect(htmlActiveAcZh).toContain('aria-expanded="true"');

    setUiLocale("en");
    const htmlEn = buildTopbarNavHtml(authStatus, "home-infra");
    expect(htmlEn).toContain("Private · Home &amp; Infra");
    expect(htmlEn).not.toMatch(/[\u4e00-\u9fff]/);
    const htmlAcEn = buildTopbarNavHtml(authStatus, "autocast");
    expect(htmlAcEn).toContain("Private · Matrix");
    expect(htmlAcEn).not.toMatch(/[\u4e00-\u9fff]/);

    // Lightweight privateSpacesSummary renders identical menu & badges even when homeInfra/autoCast are omitted
    const summaryOnlyStatus: StatusResponse = {
      ...authStatus,
      homeInfra: undefined,
      autoCast: undefined,
      privateSpacesSummary: {
        homeInfra: { overallState: "operational", onlineNodes: 4, totalNodes: 5, receivedAt: "2026-12-12T00:04:00Z" },
        autoCast: { overallState: "degraded", accountCount: 3, liveTotalEpisodes: 80, sealedEpisodes: 80, runnerState: "idle" },
      },
    };
    setUiLocale("zh-CN");
    const summaryHtmlZh = buildTopbarNavHtml(summaryOnlyStatus, "status");
    expect(summaryHtmlZh).toContain("data-private-menu-toggle");
    expect(summaryHtmlZh).toContain("4/5");
    expect(summaryHtmlZh).toContain("3 · 80/80");
    expect(summaryHtmlZh).toContain("nav-dot status-degraded");
    setUiLocale("zh-CN");
  });

  it("renders full-width AI/CPU tiered host cards, compact GPU slot matrices, 2+3 storage pools, and per-volume user storage pills without overflow or CJK leaks", () => {
    const snap: HomeInfraStoredSnapshot = {
      receivedAt: "2026-12-12T08:00:00Z",
      derivedState: "operational",
      collectorHost: "ops-node-01",
      collectedAt: "2026-12-12T08:00:00Z",
      localNodes: [],
      sites: [],
      backups: [],
      storageVolumes: [
        {
          id: "vol-ai",
          mount: "/pool/work-primary",
          label: "分布式算力主工作池 #2",
          usedGib: 240000,
          totalGib: 700000,
          usedPct: 34.3,
          sharedKey: "nfs:work-pool-2",
          poolRole: "ai_primary",
        },
        {
          id: "vol-bio",
          mount: "/pool/bio-active",
          label: "分布式基因活跃分析池 #1",
          usedGib: 1700000,
          totalGib: 1800000,
          usedPct: 94.4,
          sharedKey: "dfs:bio-pool-1",
          poolRole: "bio_active",
        },
        {
          id: "vol-z1",
          mount: "arch-z01",
          label: "ZFS 冷归档库 #1 [dg6:DEGRADED]",
          usedGib: 14000,
          totalGib: 680000,
          usedPct: 2.1,
          sharedKey: "zfs:z01",
          poolRole: "cold_archive",
          readOnly: true,
        },
        {
          id: "vol-z2",
          mount: "arch-z02",
          label: "ZFS 冷归档库 #2",
          usedGib: 350000,
          totalGib: 680000,
          usedPct: 51.5,
          sharedKey: "zfs:z02",
          poolRole: "cold_archive",
          readOnly: true,
        },
        {
          id: "vol-dell",
          mount: "/data",
          label: "企业级冷归档阵列 (6/6台在线)",
          usedGib: 1360000,
          totalGib: 1400000,
          usedPct: 97.1,
          sharedKey: "nfs:dell",
          poolRole: "cold_archive",
          readOnly: true,
        },
        {
          id: "vol-a100-cache",
          mount: "/cache",
          label: "gpu-a100-01:cache",
          hostName: "gpu-a100-01",
          usedGib: 59000,
          totalGib: 62000,
          usedPct: 95.2,
          poolRole: "local_scratch",
        },
      ],
      pveHosts: [
        {
          id: "gpu-a100-01",
          nodeId: "gpu-a100-01",
          hostName: "gpu-a100-01",
          displayName: "核心训练机 gpu-a100-01",
          roleLabel: "AI 训练与微调",
          sshCommand: "ssh 192.0.2.9",
          ip: "192.0.2.9",
          ok: true,
          state: "operational",
          cpuCoresTotal: 256,
          cpuPct: 12.5,
          load1: 32.0,
          load5: 28.0,
          load15: 24.0,
          memAvailMib: 655360,
          memTotalMib: 1048576,
          diskUsedPct: 68.0,
          storageVolumes: [
            {
              id: "vol-a100-cache",
              mount: "/cache",
              label: "gpu-a100-01:cache",
              hostName: "gpu-a100-01",
              usedGib: 59000,
              totalGib: 62000,
              usedPct: 95.2,
            },
          ],
          gpus: [
            {
              index: 0,
              name: "A100-SXM4-40GB",
              vendor: "nvidia",
              utilPct: 92,
              vramUsedMib: 38000,
              vramTotalMib: 40960,
              tempC: 66,
              owners: ["alice (37.1G)"],
            },
            {
              index: 1,
              name: "A100-SXM4-40GB",
              vendor: "nvidia",
              utilPct: 0,
              vramUsedMib: 10,
              vramTotalMib: 40960,
              tempC: 36,
            },
          ],
        },
        {
          id: "cpu-std-01",
          nodeId: "cpu-std-01",
          hostName: "cpu-std-01",
          displayName: "通用 CPU 节点 cpu-std-01",
          roleLabel: "通用 CPU 计算",
          sshCommand: "ssh 192.0.2.1",
          ip: "192.0.2.1",
          ok: true,
          state: "operational",
          cpuCoresTotal: 96,
          cpuPct: 4.0,
          load1: 3.8,
          load5: 3.2,
          load15: 2.9,
          memAvailMib: 200000,
          memTotalMib: 257024,
          diskUsedPct: 39.0,
        },
      ],
      userResources: [
        {
          user: "alice",
          cpuCoresUsed: 8.0,
          cpuPct: 800,
          memUsedGib: 64.0,
          aiCardCount: 1,
          aiVramUsedGib: 37.1,
          storageUsedGib: 1974.3,
          storageBreakdown: [
            { label: "分布式基因活跃分析池 #1 (2PB)", usedGib: 1602.1 },
            { label: "gpu-a100-01:/cache", usedGib: 372.2 },
          ],
          procCount: 4,
          activeHosts: ["gpu-a100-01"],
          topCommand: "python3",
        },
        {
          user: "bob_container",
          cpuCoresUsed: 2.0,
          cpuPct: 200,
          memUsedGib: 4.0,
          aiCardCount: 0,
          aiVramUsedGib: 0,
          storageUsedGib: 0,
          procCount: 1,
          activeHosts: ["cpu-std-01"],
          topCommand: "docker:eval",
        },
      ],
    };

    const view: HomeInfraView = {
      ownerEmail: "pi@lab.example.org",
      overallState: "operational",
      staleMinutes: 0.8,
      staleThresholdMinutes: 15,
      isStale: false,
      sharedSpace: {
        slug: "lab-compute",
        name: "课题组计算资源",
        description: "",
        visibilityMode: "internal_members",
        viewerDomains: [],
        hideIpForViewers: false,
        myRole: "viewer",
        canManage: false,
        canDelete: false,
        createdByEmail: "pi@lab.example.org",
      },
      snapshot: snap,
      history: [],
      deadman: { status: "ok", staleSince: null, lastAlertAt: null, lastRecoveryAt: null, recentEvents: [] },
    };

    const pageState: HomeInfraPageState = {
      activeTab: "home",
      tabOrder: [],
      tabReorderMode: false,
      selectedNodeId: null,
      expandedGroups: new Set(),
      layoutMode: "vertical",
      inspectorOpen: false,
      fullscreen: false,
      zoom: "fit",
      domainFilter: "all",
      userSortBy: "ai",
      showFriendDevices: false,
      notice: "",
    };

    setUiLocale("zh-CN");
    const opsHtmlZh = renderOpsSplitSection(view, snap, "2026-12-12T08:01:00Z", buildDateSeries);
    expect(opsHtmlZh).toContain("compute-ops-stack");
    expect(opsHtmlZh).toContain("compute-ai-hosts-grid");
    expect(opsHtmlZh).toContain("gpu-slot-grid");
    expect(opsHtmlZh).toContain("compute-cpu-hosts-grid");
    expect(opsHtmlZh).not.toContain("gpu-a100-01 · gpu-a100-01");
    expect(opsHtmlZh).not.toContain("本地卷 · gpu-a100-01:cache");
    expect(opsHtmlZh).toContain("本地卷 · cache");

    const poolsHtmlZh = renderStoragePoolsSection(snap, { isSharedCompute: true });
    expect(poolsHtmlZh).toContain("storage-pools-grid-writable");
    expect(poolsHtmlZh).toContain("storage-pools-grid-archive");
    expect(poolsHtmlZh).toContain("dg6:DEGRADED");
    expect(poolsHtmlZh).toContain("临界禁写");
    expect(poolsHtmlZh).not.toContain("gpu-a100-01:gpu-a100-01:cache");
    expect(poolsHtmlZh).toContain("gpu-a100-01:cache");

    // Four-tier decoupling: bio_active at 65.1% must render healthy (not high-watermark restricted)
    const tieredSnap: HomeInfraStoredSnapshot = {
      ...snap,
      storageVolumes: [
        { id: "v-ai", mount: "/pool/work-a", label: "Work Pool A", usedGib: 28000, totalGib: 100000, usedPct: 28.0, sharedKey: "s:a", poolRole: "ai_primary" },
        { id: "v-bio-ok", mount: "/pool/bio-ok", label: "Bio Pool Healthy", usedGib: 65100, totalGib: 100000, usedPct: 65.1, sharedKey: "s:b1", poolRole: "bio_active" },
        { id: "v-bio-el", mount: "/pool/bio-el", label: "Bio Pool Elevated", usedGib: 78000, totalGib: 100000, usedPct: 78.0, sharedKey: "s:b2", poolRole: "bio_active" },
        { id: "v-bio-hw", mount: "/pool/bio-hw", label: "Bio Pool High", usedGib: 86000, totalGib: 100000, usedPct: 86.0, sharedKey: "s:b3", poolRole: "bio_active" },
      ],
    };
    const tieredZh = renderStoragePoolsSection(tieredSnap, { isSharedCompute: true });
    expect(tieredZh).toContain("正常可写");
    expect(tieredZh).toContain("容量偏高");
    expect(tieredZh).toContain("高水位限写");
    expect(tieredZh.match(/正常可写/g)?.length).toBe(2);
    expect(tieredZh).not.toContain("推荐写入");
    setUiLocale("en");
    const tieredEn = renderStoragePoolsSection(tieredSnap, { isSharedCompute: true });
    expect(tieredEn).not.toMatch(/[\u4e00-\u9fff]/);
    expect(tieredEn).toContain("Writable · Healthy");
    expect(tieredEn).toContain("Elevated · Plan Cleanup");
    expect(tieredEn).toContain("High-Watermark Restricted");
    setUiLocale("zh-CN");

    const usersHtmlZh = renderUserResourcesSection(snap, pageState, { isSharedCompute: true });
    expect(usersHtmlZh).toContain("user-vol-pills");
    expect(usersHtmlZh).toContain("活跃池#1 (2PB)");
    expect(usersHtmlZh).toContain("&lt; 0.1 GiB · 无独立占盘");
    expect(usersHtmlZh).not.toContain("待统计");

    setUiLocale("en");
    const opsHtmlEn = renderOpsSplitSection(view, snap, "2026-12-12T08:01:00Z", buildDateSeries);
    const poolsHtmlEn = renderStoragePoolsSection(snap, { isSharedCompute: true });
    const usersHtmlEn = renderUserResourcesSection(snap, pageState, { isSharedCompute: true });
    expect(opsHtmlEn).not.toMatch(/[\u4e00-\u9fff]/);
    expect(poolsHtmlEn).not.toMatch(/[\u4e00-\u9fff]/);
    expect(usersHtmlEn).not.toMatch(/[\u4e00-\u9fff]/);
    setUiLocale("zh-CN");
  });

  it("renders wrappable Cluster Control Plane service cards and clipped SVG topology nodes without nowrap overflow or English CJK leaks", () => {
    const svcSnap: HomeInfraStoredSnapshot = {
      receivedAt: "2026-12-12T08:30:00Z",
      derivedState: "operational",
      collectorHost: "ctrl-node-01",
      collectedAt: "2026-12-12T08:30:00Z",
      sites: [],
      backups: [],
      localNodes: [
        {
          id: "svc-slurm-ha",
          name: "Slurm 统一调度与记账 (6节点 · 960核)",
          category: "service",
          ip: "192.0.2.86",
          ok: true,
          state: "operational",
          summary: "空闲 960/960 核 (6 台) · 运行 0 / 排队 0",
          metrics: {
            角色: "统一作业调度",
            纳管算力池: "6 台 · 960 核 (含 ext-share 384 核)",
            "四级 QoS": "pi_urgent > member_norm > heavy_long > collab_ext",
          },
        },
        {
          id: "svc-freeipa-ha",
          name: "FreeIPA 统一身份双主 HA (id-ha-01/02)",
          category: "service",
          ip: "192.0.2.82",
          ok: true,
          state: "operational",
          summary: "双主容器在线 · Kerberos / LDAP / HBAC 准入",
          metrics: {
            角色: "统一身份认证",
            双主副本: "id-ha-01 + id-ha-02",
          },
        },
        {
          id: "svc-edge-hub",
          name: "边界出网代理与内网云台 (edge-gw-01)",
          category: "service",
          ip: "192.0.2.29",
          ok: true,
          state: "operational",
          summary: "代理 :7890 (4-IP SNAT) 与内网云台在线",
          metrics: {
            角色: "边界公共服务",
            海外代理: "opl-net-hub:7890 (25 节点统一收口)",
            公共应用: "opl-cloud + Dockge (:5001)",
          },
        },
        {
          id: "svc-llm-api",
          name: "公共双模型推理 API (4+4 Blackwell)",
          category: "service",
          ip: "192.0.2.102",
          ok: true,
          state: "operational",
          summary: "DeepSeek-V4.1 :8001 + GLM-5.3-Flash :8010 就绪",
          metrics: {
            角色: "公共推理网关",
            "NUMA0 (GPU #0-3)": "DeepSeek-V4.1-Flash (:8001 · sub2api Tier-1)",
            "NUMA1 (GPU #4-7)": "GLM-5.3-Flash (:8010 · 纯 NCCL MTP=3)",
          },
        },
      ],
    };

    setUiLocale("zh-CN");
    const stripZh = renderClusterServicesStrip(svcSnap, { isSharedCompute: true });
    expect(stripZh).toContain("cluster-services-grid");
    expect(stripZh).toContain("cluster-service-specs");
    expect(stripZh).toContain("cluster-service-spec-row");
    expect(stripZh).toContain("inv-kind-pill inv-kind-service");
    expect(stripZh).toContain("pi_urgent &gt; member_norm &gt; heavy_long &gt; collab_ext");
    expect(stripZh).toContain("DeepSeek-V4.1-Flash (:8001 · sub2api Tier-1)");
    expect(stripZh).not.toContain("user-vol-pill");
    expect(stripZh).not.toContain("white-space:nowrap");

    setUiLocale("en");
    const stripEn = renderClusterServicesStrip(svcSnap, { isSharedCompute: true });
    expect(stripEn).toContain("Public Dual-Model Inference API (4+4 Blackwell)");
    expect(stripEn).toContain("Slurm Unified Scheduler &amp; Accounting (6 Nodes · 960c)");
    expect(stripEn).toContain("Pure NCCL MTP=3");
    expect(stripEn).not.toMatch(/[\u4e00-\u9fff]/);
    setUiLocale("zh-CN");

    const truncated = truncateSvgText(
      "DeepSeek-V4.1-Flash (:8001 · sub2api Tier-1) + GLM-5.3-Flash (:8010)",
      188,
      9.8,
      true,
    );
    expect(truncated.endsWith("…")).toBe(true);
    expect(estimateSvgTextWidth(truncated, 9.8, true)).toBeLessThanOrEqual(188.5);

    const svgHtml = renderTopologySvg(
      {
        viewId: "home",
        orientation: "vertical",
        title: "Test Cluster",
        subtitle: "",
        width: 1200,
        height: 400,
        nodes: [
          {
            id: "svc-llm-api",
            label: "公共双模型推理 API (4+4 Blackwell)",
            sublabel: "DeepSeek-V4.1-Flash (:8001) + GLM-5.3-Flash (:8010)",
            detailLine: "pi_urgent > member_norm > heavy_long > collab_ext",
            kind: "service",
            state: "operational",
            badgeText: "在线",
            x: 20,
            y: 44,
            w: 214,
            h: 78,
          },
        ],
        edges: [],
        defaultSelectedId: "svc-llm-api",
      },
      "svc-llm-api",
      "fit",
    );
    expect(svgHtml).toContain('<clipPath id="bp-home-node-clip-0">');
    expect(svgHtml).toContain('clip-path="url(#bp-home-node-clip-0)"');
  });

  it("loads starter services from declarative config/endpoints.json and toggles zh-CN / en UI locale", () => {
    expect(INSTANCE_CONFIG.services.length).toBeGreaterThanOrEqual(1);
    expect(CAPABILITIES_CONFIG.auth.allowTokenLogin).toBe(true);

    setUiLocale("zh-CN");
    expect(tr("全部正常", "All Systems Operational")).toBe("全部正常");
    expect(stateLabel("operational")).toBe("运行正常");
    expect(fmtRelativeSync("2026-12-09T00:00:00Z", Date.parse("2026-12-09T00:05:00Z")).relative).toBe(
      "5 分钟前同步",
    );

    const next = toggleUiLocale();
    expect(next).toBe("en");
    expect(tr("全部正常", "All Systems Operational")).toBe("All Systems Operational");
    expect(stateLabel("operational")).toBe("Operational");
    expect(fmtRelativeSync("2026-12-09T00:00:00Z", Date.parse("2026-12-09T00:05:00Z")).relative).toBe(
      "Synced 5m ago",
    );

    const sampleStatus: StatusResponse = {
      generatedAt: "2026-12-09T00:05:00Z",
      windowDays: 90,
      authenticated: false,
      overallState: "operational",
      auth: { providerName: "OIDC SSO", loginUrl: "/auth/login" },
      regions: INSTANCE_CONFIG.regions.map((r) => ({
        id: r.id,
        priority: r.priority,
        name: r.publicName ?? r.name,
        tierLabel: r.publicTierLabel ?? r.tierLabel,
        subtitle: r.publicSubtitle ?? r.subtitle,
      })),
      services: INSTANCE_CONFIG.services.map((s) => ({
        id: s.id,
        name: s.publicName ?? s.name,
        region: s.region,
        tier: s.tier,
        group: s.group,
        visibility: s.visibility,
        kind: s.kind,
        endpoint: s.endpoint,
        description: s.publicDescription ?? s.description,
        state: "operational",
        ok: true,
        statusCode: 200,
        latencyMs: 38,
        checkedAt: "2026-12-09T00:05:00Z",
        uptimePct: 100,
        detail: {},
        bars: [],
      })),
      incidents: [],
    };
    const graph = buildCloudTopologyGraph(sampleStatus);
    expect(graph.nodes.some((n) => n.id === "topo-root")).toBe(true);
    expect(graph.nodes.some((n) => n.id === "topo-reg-core")).toBe(true);
    expect(graph.edges.length).toBeGreaterThanOrEqual(1);
    setUiLocale("zh-CN");
  });

  it("supports npm run init -- --dry-run and passes public-release-check with 0 violations", () => {
    const initOut = execFileSync(
      process.execPath,
      [
        path.join(ROOT, "scripts", "init.mjs"),
        "--name",
        "Demo Studio",
        "--origin",
        "https://status.demo.example",
        "--endpoints",
        "API=https://api.demo.example/healthz,Portal=https://demo.example/",
        "--dry-run",
      ],
      { encoding: "utf8" },
    );
    const parsedInit = JSON.parse(initOut) as {
      ok: boolean;
      dryRun: boolean;
      brand: string;
      servicesConfigured: Array<{ id: string }>;
    };
    expect(parsedInit.ok).toBe(true);
    expect(parsedInit.dryRun).toBe(true);
    expect(parsedInit.brand).toBe("Demo Studio");
    expect(parsedInit.servicesConfigured.length).toBe(2);

    const checkOut = execFileSync(
      process.execPath,
      [path.join(ROOT, "scripts", "public-release-check.mjs")],
      { encoding: "utf8" },
    );
    const parsedCheck = JSON.parse(checkOut) as { ok: boolean; violations: number };
    expect(parsedCheck.ok).toBe(true);
    expect(parsedCheck.violations).toBe(0);
  });

  it("enforces multi-width responsive & CSS subgrid invariants across main, 3D, and Pixel stylesheets", async () => {
    const fs = await import("node:fs");
    const stylesDir = path.join(ROOT, "web", "styles");
    const cssFiles = fs.readdirSync(stylesDir).filter((f) => f.endsWith(".css"));
    expect(cssFiles.length).toBeGreaterThanOrEqual(6);

    for (const file of cssFiles) {
      const css = fs.readFileSync(path.join(stylesDir, file), "utf8");
      // 1. Every subgrid rule block must explicitly clamp its column track to minmax(0, 1fr)
      //    and must never declare layout containment (container / container-type) on the subgrid item itself.
      const ruleBlocks = css.match(/[^{}]+\{[^{}]*\}/g) ?? [];
      for (const block of ruleBlocks) {
        if (block.includes("grid-template-rows: subgrid")) {
          expect(block, `${file} subgrid block missing explicit minmax(0, 1fr) column`).toContain(
            "grid-template-columns: minmax(0, 1fr)",
          );
          expect(block, `${file} subgrid block must not set container containment`).not.toMatch(
            /\bcontainer(?:-type)?\s*:/,
          );
        }
      }
      // 2. Every auto-fit / auto-fill minmax() grid must clamp min track width via min(..., 100%) for 320px safety.
      const rawAutoMinmax = css.match(/repeat\(\s*auto-(?:fit|fill)\s*,\s*minmax\(\s*\d+px/g);
      expect(rawAutoMinmax, `${file} has unclamped repeat(auto-fit/fill, minmax(Npx, ...))`).toBeNull();
    }

    const homeInfraCss = fs.readFileSync(path.join(stylesDir, "home-infra.css"), "utf8");
    const fleetCardBlock = homeInfraCss.match(/\.fleet-host-card\s*\{[^}]*\}/)?.[0] ?? "";
    expect(fleetCardBlock).not.toMatch(/\bcontainer(?:-type)?\s*:/);
    expect(homeInfraCss).toContain("container: fleet-accel / inline-size;");

    const appTs = fs.readFileSync(path.join(ROOT, "web", "app.ts"), "utf8");
    expect(appTs).toContain("clampPopoverMenuToViewport");
    expect(appTs).toContain("clampAllOpenTopbarPopovers");

    const pixelCss = fs.readFileSync(path.join(ROOT, "factory-pixel", "src", "styles.css"), "utf8");
    expect(pixelCss).toContain("max-width: calc(100% - 176px)");
    const threeCss = fs.readFileSync(path.join(ROOT, "factory-3d", "src", "styles", "app.css"), "utf8");
    expect(threeCss).toContain("@media (max-width: 1200px)");
    expect(threeCss).toContain("@media (max-width: 720px)");
  });
});
