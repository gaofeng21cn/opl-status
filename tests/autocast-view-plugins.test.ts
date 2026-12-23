import fs from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { tryServeFactory3dNodeAsset } from "../src/node/server.ts";
import type { AutoCastView } from "../src/types.ts";
import { resetCachedOplLangForTests, setUiLocale } from "../web/shared/i18n.ts";
import {
  listAutoCastViewPlugins,
  resolveAutoCastViewPlugin,
  resolvePluginBadge,
  resolvePluginLabel,
} from "../web/views/autocast-view-registry.ts";
import { renderAutoCastPage } from "../web/views/autocast.ts";

describe("AutoCast pluggable view registry, 2+2 cognitive switcher & pixel bundle", () => {
  afterEach(() => {
    setUiLocale("zh-CN");
    resetCachedOplLangForTests();
  });

  it("resolves built-in view modes, aliases, bilingual labels, and 2+2 cognitive groups cleanly", () => {
    const plugins = listAutoCastViewPlugins();
    const ids = plugins.map((p) => p.id);
    expect(ids).toEqual(["overview", "factory", "pixel", "workshop3d"]);
    expect(plugins.map((p) => p.group)).toEqual(["data", "data", "spatial", "spatial"]);

    setUiLocale("zh-CN");
    expect(plugins.map((p) => resolvePluginLabel(p))).toEqual([
      "矩阵总览",
      "实时产线",
      "像素车间",
      "3D 沙盘",
    ]);
    expect(resolvePluginBadge(resolveAutoCastViewPlugin("pixel"))).toBe("");
    expect(resolvePluginBadge(resolveAutoCastViewPlugin("workshop3d"))).toBe("");

    setUiLocale("en");
    expect(plugins.map((p) => resolvePluginLabel(p))).toEqual([
      "Overview",
      "Live Pipeline",
      "Pixel Floor",
      "3D Diorama",
    ]);

    expect(resolveAutoCastViewPlugin("2.5d").id).toBe("pixel");
    expect(resolveAutoCastViewPlugin("pixel").entry).toBe("/autocast/pixel/");
    expect(resolveAutoCastViewPlugin("3d").id).toBe("workshop3d");
    expect(resolveAutoCastViewPlugin("diorama").id).toBe("workshop3d");
    expect(resolveAutoCastViewPlugin("unknown").id).toBe("overview");
  });

  it("renders 2+2 grouped switcher with formatted dynamic badges on data views, vertical divider, and zero static badges on spatial views", () => {
    const mockRoot = {
      innerHTML: "",
      querySelector: () => null,
      querySelectorAll: () => [],
    } as unknown as HTMLElement;

    const sampleAc: AutoCastView = {
      ownerEmail: "owner@example.com",
      overallState: "operational",
      headline: "V3 状态中枢运行平稳",
      headlineEn: "V3 State Hub Healthy",
      subheadline: "守恒恒等已对齐",
      subheadlineEn: "Conservation invariant aligned",
      staleRunningMinutes: 20,
      prodSyncMinutes: 1,
      pubSyncMinutes: 1,
      production: {
        receivedAt: "2026-12-23T10:00:00Z",
        collectorHost: "ws-m5",
        collectedAt: "2026-12-23T10:00:00Z",
        summary: {
          totalSeries: 180,
          totalPlannedEpisodes: 1963,
          totalSealedEpisodes: 1963,
          papercutSeries: 180,
          papercutEpisodes: 1963,
          t1VividEpisodes: 0,
          collageEpisodes: 0,
          catalogCheckOk: true,
          qualityDebtCount: 0,
        },
        series: [],
      },
      publish: null,
      liveFloor: {
        schema: "opl.autocast_live_floor.v1",
        collectorHost: "ws-m5",
        collectedAt: "2026-12-23T10:00:00Z",
        receivedAt: "2026-12-23T10:00:01Z",
        activeWorkCount: 2,
        guardian: {
          online: true,
          vaultMounted: true,
          uptimeSeconds: 3600,
          managedPoolsTotal: 4,
          poolsRunning: 2,
          poolsCompleted: 2,
          totalAutoHeals: 0,
        },
        workloads: {
          remake: { total: 10, completed: 8, inFlight: 2, remaining: 2, etaLabel: "今晚完成", etaLabelEn: "Tonight", reason: "升级", reasonEn: "Upgrade" },
          newProd: { total: 10, completed: 10, inFlight: 0, remaining: 0, etaLabel: "已完工", etaLabelEn: "Done", note: "正常", noteEn: "OK" },
          inPlaceUpdate: { total: 10, completed: 10, readyOnVault: 0, inFlight: 0, remaining: 0, etaLabel: "已替换", etaLabelEn: "Swapped", note: "保赞藏", noteEn: "Keep saves" },
          newPublish: { totalQueued: 50, dailyQuotaPerAccount: 50, activeAccounts: 2, nextWindowLabel: "00:06 自动首发", nextWindowLabelEn: "00:06 Auto" },
        },
        stages: [],
        nodes: [],
        workerPools: [],
        activeEpisodes: [],
      },
      funnel: {
        totalSeries: 180,
        graduatedSeriesCount: 160,
        plannedEpisodes: 1963,
        sealedEpisodes: 1963,
        papercutSealedEpisodes: 1963,
        papercutLiveEpisodes: 1378,
        stagedPendingPublishEpisodes: 585,
        liveTotalEpisodes: 1378,
        liveAlignedEpisodes: 1378,
        liveOutdatedEpisodes: 0,
        localOnlyEpisodes: 0,
        planningSeriesCount: 0,
        planningEpisodesCount: 0,
      },
      reconciledSeries: [],
      upgradeCandidates: [],
      history: [],
      deadman: {
        status: "ok",
        reason: null,
        alertSince: null,
        lastAlertAt: null,
        lastRecoveryAt: null,
        recentEvents: [],
      },
    };

    setUiLocale("zh-CN");
    renderAutoCastPage(
      mockRoot,
      { generatedAt: "2026-12-23T10:00:05Z", autoCast: sampleAc },
      {
        filter: "delivered",
        search: "",
        selectedEpisodeKey: null,
        showPendingQueues: false,
        notice: "",
        viewMode: "workshop3d",
      },
      { onStateChange: () => {}, onTestAlert: async () => {} },
    );

    const tabsBlockZh = mockRoot.innerHTML.match(/<div class="ac-mode-tabs">[\s\S]*?<\/div>/)?.[0] ?? "";
    expect(tabsBlockZh).toContain("矩阵总览");
    expect(tabsBlockZh).toContain("1,963 篇");
    expect(tabsBlockZh).not.toContain("账号 ·");
    expect(tabsBlockZh).toContain("实时产线");
    expect(tabsBlockZh).toContain("2 项运行中");
    expect(tabsBlockZh).not.toContain("此刻");
    expect(tabsBlockZh).toContain('class="ac-mode-divider" role="separator"');
    expect(tabsBlockZh).toContain("像素车间");
    expect(tabsBlockZh).toContain("3D 沙盘");
    expect(tabsBlockZh).not.toContain("像素工坊");
    expect(tabsBlockZh).not.toContain("三维沙盘");

    // Verify exact 2 badges in total (only on overview & factory; 0 on pixel & workshop3d)
    const badgeCountZh = (tabsBlockZh.match(/class="ac-mode-badge\b/g) ?? []).length;
    expect(badgeCountZh).toBe(2);
    // Verify divider sits strictly between factory and pixel
    const idxFactory = tabsBlockZh.indexOf('data-ac-view-mode="factory"');
    const idxDivider = tabsBlockZh.indexOf('class="ac-mode-divider"');
    const idxPixel = tabsBlockZh.indexOf('data-ac-view-mode="pixel"');
    expect(idxFactory).toBeGreaterThan(0);
    expect(idxDivider).toBeGreaterThan(idxFactory);
    expect(idxPixel).toBeGreaterThan(idxDivider);

    // Verify English parity & idle fallback ("Standby")
    setUiLocale("en");
    const idleAc: AutoCastView = {
      ...sampleAc,
      liveFloor: { ...sampleAc.liveFloor!, activeWorkCount: 0 },
    };
    renderAutoCastPage(
      mockRoot,
      { generatedAt: "2026-12-23T10:00:05Z", autoCast: idleAc },
      {
        filter: "delivered",
        search: "",
        selectedEpisodeKey: null,
        showPendingQueues: false,
        notice: "",
        viewMode: "pixel",
      },
      { onStateChange: () => {}, onTestAlert: async () => {} },
    );
    const tabsBlockEn = mockRoot.innerHTML.match(/<div class="ac-mode-tabs">[\s\S]*?<\/div>/)?.[0] ?? "";
    expect(tabsBlockEn).toContain("Overview");
    expect(tabsBlockEn).toContain("1,963 Items");
    expect(tabsBlockEn).toContain("Live Pipeline");
    expect(tabsBlockEn).toContain("Standby");
    expect(tabsBlockEn).toContain("Pixel Floor");
    expect(tabsBlockEn).toContain("3D Diorama");
    expect(tabsBlockEn).not.toMatch(/[\u4e00-\u9fff]/);
    expect((tabsBlockEn.match(/class="ac-mode-badge\b/g) ?? []).length).toBe(2);
  });

  it("serves built /autocast/pixel/ bundle with strict CSP and redirects missing slash", () => {
    const pixelIndex = path.resolve(process.cwd(), "dist/public-assets/autocast/pixel/index.html");
    expect(fs.existsSync(pixelIndex)).toBe(true);

    const redir = tryServeFactory3dNodeAsset(new URL("http://localhost/autocast/pixel?demo=1"), "GET");
    expect(redir?.status).toBe(302);
    expect(redir?.headers.get("Location")).toBe("/autocast/pixel/?demo=1");

    const htmlResp = tryServeFactory3dNodeAsset(new URL("http://localhost/autocast/pixel/"), "GET");
    expect(htmlResp?.status).toBe(200);
    expect(htmlResp?.headers.get("Content-Security-Policy")).toContain("default-src 'self'");
  });
});
