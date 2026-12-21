import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it, vi } from "vitest";
import { evaluateRuntimeEnvironment } from "../config/environment.config.ts";
import { CAPABILITIES_CONFIG } from "../config/capabilities.config.ts";
import { INSTANCE_CONFIG } from "../config/instance.config.ts";
import { handleHttpRequest } from "../src/api.ts";
import { signPayload } from "../src/auth/oidc.ts";
import { buildSharedSpaceComputeDemoPayload } from "../src/routes/shared-spaces.ts";
import type { AutoCastView, HomeInfraView } from "../src/types.ts";
import { resolveOplCookieDomain } from "../web/brand-kit/opl-lang.ts";
import { renderHomeInfraPage } from "../web/home-infra/index.ts";
import { buildDateSeries } from "../web/shared/format.ts";
import {
  getUiLocale,
  localizeDynamicText,
  resetCachedOplLangForTests,
  setUiLocale,
} from "../web/shared/i18n.ts";
import type { StatusResponse } from "../web/shared/types.ts";
import { renderAutoCastPage } from "../web/views/autocast.ts";
import * as cloudTopologyMod from "../web/views/cloud-topology.ts";
import { renderStatusDashboardView } from "../web/views/status-dashboard.ts";
import { createTestD1 } from "./d1-mock.ts";
import { makeEnv } from "./helpers.ts";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const CJK_RE = /[\u4e00-\u9fff]/;

function walkTsFiles(dir: string, out: string[] = []): string[] {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      walkTsFiles(full, out);
    } else if (entry.isFile() && entry.name.endsWith(".ts")) {
      out.push(full);
    }
  }
  return out;
}

class MockElement {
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

describe("i18n Anti-Drift Gate: OS-Language Detection, Chinese-First Fallback, 100% English Parity & Zero Private Leaks", () => {
  afterEach(() => {
    setUiLocale("zh-CN");
    resetCachedOplLangForTests();
    vi.unstubAllGlobals();
  });

  it("follows OS/browser navigator.languages by default, falls back to zh-CN, and honors explicit opl_lang override", () => {
    const store = new Map<string, string>();
    const makeWindow = () => ({
      location: { hostname: "status.demo.example", search: "", protocol: "https:" },
      localStorage: {
        getItem: (k: string) => store.get(k) ?? null,
        setItem: (k: string, v: string) => store.set(k, v),
      },
      dispatchEvent: () => true,
      addEventListener: () => {},
    });

    vi.stubGlobal("navigator", { language: "zh-CN", languages: ["zh-CN", "en-US"] });
    vi.stubGlobal("window", makeWindow());
    vi.stubGlobal("document", { cookie: "", documentElement: { lang: "zh-CN", dataset: {} } });
    resetCachedOplLangForTests();
    expect(getUiLocale()).toBe("zh-CN");
    expect(store.has("opl-lang")).toBe(false);

    vi.stubGlobal("navigator", { language: "en-US", languages: ["en-US", "en"] });
    resetCachedOplLangForTests();
    expect(getUiLocale()).toBe("en");
    expect(store.has("opl-lang")).toBe(false);

    vi.stubGlobal("navigator", { language: "", languages: [] });
    resetCachedOplLangForTests();
    expect(getUiLocale()).toBe("zh-CN");

    vi.stubGlobal("navigator", { language: "en-US", languages: ["en-US", "en"] });
    setUiLocale("zh-CN");
    expect(getUiLocale()).toBe("zh-CN");
    expect(store.get("opl-lang")).toBe("zh-CN");

    expect(resolveOplCookieDomain("status.demo.example")).toBe(".demo.example");
    expect(resolveOplCookieDomain("localhost")).toBe("");
    expect(resolveOplCookieDomain("127.0.0.1")).toBe("");
  });

  it("enforces zero unwrapped CJK UI literals across all web/**/*.ts view and helper files", () => {
    const webDir = path.join(ROOT, "web");
    const allowlist = new Set([
      path.join(webDir, "shared", "i18n.ts"),
      path.join(webDir, "brand-kit", "opl-lang.ts"),
      path.join(webDir, "brand-kit", "opl-switcher.ts"),
      path.join(webDir, "brand-kit", "opl-theme.ts"),
    ]);

    const violations: string[] = [];
    for (const file of walkTsFiles(webDir)) {
      if (allowlist.has(file)) continue;
      const lines = fs.readFileSync(file, "utf8").split(/\r?\n/);
      lines.forEach((line, idx) => {
        const trimmed = line.trim();
        if (trimmed.startsWith("//") || trimmed.startsWith("*")) return;
        if (!CJK_RE.test(line)) return;
        const windowText = lines.slice(Math.max(0, idx - 3), Math.min(lines.length, idx + 4)).join("\n");
        const isGuarded =
          windowText.includes("tr(") ||
          windowText.includes("oplTr(") ||
          windowText.includes('getUiLocale() === "en"') ||
          windowText.includes(".includes(");
        if (!isGuarded) {
          violations.push(`${path.relative(ROOT, file)}:${idx + 1}: ${trimmed}`);
        }
      });
    }

    expect(violations).toEqual([]);
  });

  it("enforces 100% CJK-free *En translation completeness across INSTANCE_CONFIG and evaluateRuntimeEnvironment", () => {
    const missingOrCjk: string[] = [];
    const checkPair = (label: string, baseVal: string | undefined, enVal: string | undefined) => {
      if (enVal && CJK_RE.test(enVal)) {
        missingOrCjk.push(`${label}: contains CJK -> ${enVal}`);
        return;
      }
      if (baseVal && CJK_RE.test(baseVal) && (!enVal || enVal.trim().length === 0)) {
        missingOrCjk.push(`${label}: missing English translation for "${baseVal}"`);
      }
    };

    const b = INSTANCE_CONFIG.brand;
    checkPair("brand.siteTitleEn", b.siteTitle, b.siteTitleEn);
    checkPair("brand.adminDashboardTitleEn", b.adminDashboardTitle, b.adminDashboardTitleEn);
    checkPair("brand.homeInfraTitleEn", b.homeInfraTitle, b.homeInfraTitleEn);
    checkPair("brand.alertsTitleEn", b.alertsTitle, b.alertsTitleEn);
    checkPair("brand.footerEngine.publicTextEn", b.footerEngine.publicText, b.footerEngine.publicTextEn);
    checkPair("brand.footerEngine.adminTextEn", b.footerEngine.adminText, b.footerEngine.adminTextEn);
    checkPair("brand.matrixTitles.publicTextEn", b.matrixTitles.publicText, b.matrixTitles.publicTextEn);
    checkPair("brand.matrixTitles.adminTextEn", b.matrixTitles.adminText, b.matrixTitles.adminTextEn);
    checkPair("brand.headlines.operational.publicTitleEn", b.headlines.operational.publicTitle, b.headlines.operational.publicTitleEn);
    checkPair("brand.headlines.operational.publicSubEn", b.headlines.operational.publicSub, b.headlines.operational.publicSubEn);
    checkPair("brand.headlines.operational.adminTitleEn", b.headlines.operational.adminTitle, b.headlines.operational.adminTitleEn);
    checkPair("brand.headlines.operational.adminSubEn", b.headlines.operational.adminSub, b.headlines.operational.adminSubEn);
    checkPair("brand.headlines.degradedAuxOnly.publicTitleTemplateEn", b.headlines.degradedAuxOnly.publicTitleTemplate, b.headlines.degradedAuxOnly.publicTitleTemplateEn);
    checkPair("brand.headlines.degradedAuxOnly.adminTitleTemplateEn", b.headlines.degradedAuxOnly.adminTitleTemplate, b.headlines.degradedAuxOnly.adminTitleTemplateEn);
    checkPair("brand.headlines.degradedGeneral.titleEn", b.headlines.degradedGeneral.title, b.headlines.degradedGeneral.titleEn);
    checkPair("brand.headlines.outage.publicTitleEn", b.headlines.outage.publicTitle, b.headlines.outage.publicTitleEn);
    checkPair("brand.headlines.outage.adminTitleEn", b.headlines.outage.adminTitle, b.headlines.outage.adminTitleEn);
    checkPair("brand.headlines.initializing.titleEn", b.headlines.initializing.title, b.headlines.initializing.titleEn);

    for (const r of INSTANCE_CONFIG.regions) {
      checkPair(`region.${r.id}.nameEn`, r.name, r.nameEn);
      checkPair(`region.${r.id}.tierLabelEn`, r.tierLabel, r.tierLabelEn);
      checkPair(`region.${r.id}.roleBadgeEn`, r.roleBadge, r.roleBadgeEn);
      checkPair(`region.${r.id}.subtitleEn`, r.subtitle, r.subtitleEn);
      checkPair(`region.${r.id}.publicNameEn`, r.publicName, r.publicNameEn);
      checkPair(`region.${r.id}.publicTierLabelEn`, r.publicTierLabel, r.publicTierLabelEn);
      checkPair(`region.${r.id}.publicSubtitleEn`, r.publicSubtitle, r.publicSubtitleEn);
      checkPair(`region.${r.id}.costSummaryPrivateEn`, r.costSummaryPrivate, r.costSummaryPrivateEn);
      for (const sec of r.sections ?? []) {
        checkPair(`region.${r.id}.sec.${sec.group}.adminTitleEn`, sec.adminTitle, sec.adminTitleEn);
        checkPair(`region.${r.id}.sec.${sec.group}.adminBadgeEn`, sec.adminBadge, sec.adminBadgeEn);
        checkPair(`region.${r.id}.sec.${sec.group}.publicTitleEn`, sec.publicTitle, sec.publicTitleEn);
      }
    }

    for (const s of INSTANCE_CONFIG.services) {
      checkPair(`service.${s.id}.nameEn`, s.name, s.nameEn);
      checkPair(`service.${s.id}.descriptionEn`, s.description, s.descriptionEn);
      checkPair(`service.${s.id}.publicNameEn`, s.publicName, s.publicNameEn);
      checkPair(`service.${s.id}.publicDescriptionEn`, s.publicDescription, s.publicDescriptionEn);
    }

    for (const h of INSTANCE_CONFIG.hosts) {
      checkPair(`host.${h.id}.titleEn`, h.title, h.titleEn);
      checkPair(`host.${h.id}.dataSourceLabelEn`, h.dataSourceLabel, h.dataSourceLabelEn);
      checkPair(`host.${h.id}.toggleLabelEn`, h.toggleLabel, h.toggleLabelEn);
    }

    for (const item of INSTANCE_CONFIG.billing.baselineItems) {
      checkPair(`billing.${item.id}.providerEn`, item.provider, item.providerEn);
      checkPair(`billing.${item.id}.resourceNameEn`, item.resourceName, item.resourceNameEn);
      checkPair(`billing.${item.id}.specEn`, item.spec, item.specEn);
      checkPair(`billing.${item.id}.billingModelEn`, item.billingModel, item.billingModelEn);
      checkPair(`billing.${item.id}.currencyLabelEn`, item.currencyLabel, item.currencyLabelEn);
      checkPair(`billing.${item.id}.expiresAtEn`, item.expiresAt, item.expiresAtEn);
      checkPair(`billing.${item.id}.notesEn`, item.notes, item.notesEn);
    }

    checkPair(
      "billing.tencentStaticBaseline.noteEn",
      INSTANCE_CONFIG.billing.tencentStaticBaseline.note,
      INSTANCE_CONFIG.billing.tencentStaticBaseline.noteEn,
    );
    checkPair("autoCast.pageTitleEn", INSTANCE_CONFIG.autoCast.pageTitle, INSTANCE_CONFIG.autoCast.pageTitleEn);

    const db = createTestD1();
    const envReport = evaluateRuntimeEnvironment(makeEnv(db), null);
    for (const envItem of envReport.items) {
      checkPair(`runtimeEnv.${envItem.id}.labelEn`, envItem.label, envItem.labelEn);
      checkPair(`runtimeEnv.${envItem.id}.detailEn`, envItem.detail, envItem.detailEn);
    }

    expect(missingOrCjk).toEqual([]);
  });

  it("renders public status, admin status, home-infra, and autocast views in English with zero CJK leaks and zero public infra leaks", async () => {
    const db = createTestD1();
    const adminPasscode = "example-admin-passcode-16chars-ok";
    const env = makeEnv(db, {
      ADMIN_ACCESS_TOKEN: adminPasscode,
      ADMIN_TOKEN_EMAIL: "ops@example.com",
    });

    // 1. Verify anonymous public /api/status sanitizes private *En fields
    const pubResp = await handleHttpRequest(new Request(`${env.APP_ORIGIN}/api/status?days=30`), env);
    expect(pubResp.status).toBe(200);
    const pubData = (await pubResp.json()) as StatusResponse;
    expect(pubData.authenticated).toBe(false);
    for (const reg of pubData.regions) {
      const cfgReg = INSTANCE_CONFIG.regions.find((r) => r.id === reg.id);
      if (cfgReg?.publicNameEn) {
        expect(reg.nameEn).toBe(cfgReg.publicNameEn);
      }
      for (const sec of reg.sections ?? []) {
        expect(sec.adminTitle).toBeUndefined();
        expect(sec.adminTitleEn).toBeUndefined();
        expect(sec.adminBadge).toBeUndefined();
        expect(sec.adminBadgeEn).toBeUndefined();
      }
    }

    // 2. Authenticate admin session (via HMAC-signed session cookie so both OIDC-only and token-enabled overlays are tested) & fetch full /api/status
    const signedAdmin = await signPayload(
      env.SESSION_SECRET,
      JSON.stringify({
        v: 1,
        sid: "test-i18n-sid",
        sub: "user-admin",
        email: "ops@example.com",
        name: "Ops Admin",
        role: CAPABILITIES_CONFIG.auth.adminRoleValue,
        notificationEmail: "ops@example.com",
        notificationEmailVerified: true,
        exp: Math.floor(Date.now() / 1000) + 3600,
        d1Persisted: false,
      }),
    );
    const cookiePair = `opl_status_sid=${encodeURIComponent(signedAdmin)}`;
    const adminResp = await handleHttpRequest(
      new Request(`${env.APP_ORIGIN}/api/status?days=30`, { headers: { Cookie: cookiePair } }),
      env,
    );
    const adminData = (await adminResp.json()) as StatusResponse;
    expect(adminData.authenticated).toBe(true);

    // 3. Switch to English & render all major views into DOM shims, asserting zero CJK characters
    vi.stubGlobal("document", {
      title: "",
      cookie: "opl_lang=en",
      documentElement: { lang: "en", dataset: { lang: "en" } },
      getElementById: () => null,
    });
    vi.stubGlobal("CSS", { escape: (s: string) => s });
    setUiLocale("en");
    expect(getUiLocale()).toBe("en");

    const pubRoot = new MockElement() as unknown as HTMLElement;
    renderStatusDashboardView(pubRoot, pubData, {
      currentDays: 30,
      expandedPanels: new Set(["pack:hk-relay-pack"]),
      cloudTopoState: {
        zoom: "fit",
        selectedNodeId: null,
        collapsed: false,
        inspectorOpen: true,
        fullscreen: false,
      },
      dashboardNotice: "",
      onDaysChange: () => {},
      onNoticeChange: () => {},
      onRerender: () => {},
      onReloadStatus: async () => {},
    });
    expect(pubRoot.innerHTML.length).toBeGreaterThan(500);
    expect(pubRoot.innerHTML).not.toMatch(CJK_RE);

    // Also verify full lazy-loaded cloud-topology blueprint renders zero CJK in English
    renderStatusDashboardView(pubRoot, pubData, {
      currentDays: 30,
      expandedPanels: new Set(["pack:hk-relay-pack"]),
      cloudTopoState: {
        zoom: "fit",
        selectedNodeId: null,
        collapsed: false,
        inspectorOpen: true,
        fullscreen: false,
      },
      cloudTopologyMod,
      dashboardNotice: "",
      onDaysChange: () => {},
      onNoticeChange: () => {},
      onRerender: () => {},
      onReloadStatus: async () => {},
    });
    expect(pubRoot.innerHTML).toContain("cloud-topo-canvas-scroll");
    expect(pubRoot.innerHTML).not.toMatch(CJK_RE);

    const adminRoot = new MockElement() as unknown as HTMLElement;
    renderStatusDashboardView(adminRoot, adminData, {
      currentDays: 30,
      expandedPanels: new Set(["ops:drawer", "billing:recycling", "pack:tw-backups", "pack:ci-runners"]),
      cloudTopoState: {
        zoom: "fit",
        selectedNodeId: null,
        collapsed: false,
        inspectorOpen: true,
        fullscreen: false,
      },
      cloudTopologyMod,
      dashboardNotice: "由 ops@example.com 手工校对更新",
      onDaysChange: () => {},
      onNoticeChange: () => {},
      onRerender: () => {},
      onReloadStatus: async () => {},
    });
    expect(adminRoot.innerHTML.length).toBeGreaterThan(1000);
    expect(adminRoot.innerHTML).not.toMatch(CJK_RE);

    if (CAPABILITIES_CONFIG.auth.allowTokenLogin) {
      const loginEnResp = await handleHttpRequest(
        new Request(`${env.APP_ORIGIN}/auth/login?mode=token`, {
          headers: { Cookie: "opl_lang=en; opl_theme=dark" },
        }),
        env,
      );
      expect(loginEnResp.status).toBe(200);
      const loginEnHtml = await loginEnResp.text();
      expect(loginEnHtml).toContain('lang="en" data-theme="dark"');
      expect(loginEnHtml).toContain("/opl-app-icon.webp");
      expect(loginEnHtml).not.toMatch(CJK_RE);
    }

    // Home Infra view (populated snapshot)
    const homeRoot = new MockElement() as unknown as HTMLElement;
    const sampleHome: HomeInfraView = {
      ownerEmail: "ops@example.com",
      overallState: "operational",
      staleMinutes: 1.2,
      staleThresholdMinutes: 15,
      isStale: false,
      snapshot: {
        receivedAt: "2026-12-11T00:00:00Z",
        derivedState: "operational",
        collectorHost: "hv-02",
        collectedAt: "2026-12-11T00:00:00Z",
        wan: {
          status: "online",
          latencyMs: 4.2,
          downloadMbps: 920,
          uploadMbps: 110,
          clients: 28,
          source: "UniFi",
        },
        localNodes: [
          {
            id: "home-gateway",
            name: "Core Gateway",
            category: "gateway",
            ip: "192.0.2.3",
            ok: true,
            state: "operational",
            latencyMs: 1,
            summary: "Core L3 Gateway",
          },
        ],
        sites: [
          {
            id: "s-home",
            name: "home",
            model: "UDM SE",
            version: "4.1.13",
            connected: true,
            state: "operational",
            deviceTotal: 4,
            deviceOnline: 4,
            coreDevices: [],
            devices: [],
          },
        ],
        backups: [
          {
            name: "Daily Offsite Archive",
            ok: true,
            ageHours: 3.5,
            detail: "AES-256 verified",
            sizeBytes: 104857600,
          },
        ],
      },
      tenantSpace: {
        tenantSub: "user-1",
        tenantEmail: "ops@example.com",
        displayName: "Ops",
        staleThresholdMinutes: 15,
        autocastStaleMinutes: 20,
        encryption: "AES-256-GCM",
        alertsEnabled: true,
        tokens: [],
      },
      history: [],
      deadman: {
        status: "ok",
        staleSince: null,
        lastAlertAt: null,
        lastRecoveryAt: null,
        recentEvents: [],
      },
    };
    renderHomeInfraPage(
      homeRoot,
      { generatedAt: "2026-12-11T00:01:00Z", homeInfra: sampleHome },
      {
        activeTab: "home",
        tabOrder: [],
        tabReorderMode: false,
        layoutMode: "vertical",
        expandedGroups: new Set(),
        selectedNodeId: null,
        inspectorOpen: true,
        fullscreen: false,
        zoom: "fit",
        domainFilter: "all",
        userSortBy: "ai",
        showFriendDevices: true,
        showTenantAccess: true,
        newTokenPlaintext: "opls_demo_token",
        notice: "",
      },
      buildDateSeries,
      {
        onStateChange: () => {},
        onTestAlert: async () => {},
      },
    );
    expect(homeRoot.innerHTML.length).toBeGreaterThan(800);
    expect(homeRoot.innerHTML).not.toMatch(CJK_RE);

    // Shared Compute Cluster view (populated demo snapshot with inference gateway & 3-tier storage pools)
    const computeRoot = new MockElement() as unknown as HTMLElement;
    const demoPayload = buildSharedSpaceComputeDemoPayload(
      "课题组计算资源",
      "lab-compute",
      "2026-12-11T00:00:00Z",
    );
    const sampleComputeView: HomeInfraView = {
      ...sampleHome,
      sharedSpace: {
        slug: "lab-compute",
        name: "课题组计算资源",
        description: "",
        visibilityMode: "internal_members",
        viewerDomains: ["lab.example.org"],
        hideIpForViewers: false,
        myRole: "viewer",
        canManage: false,
        canDelete: false,
        createdByEmail: "pi@lab.example.org",
      },
      snapshot: {
        ...demoPayload,
        receivedAt: "2026-12-11T00:00:00Z",
        derivedState: "operational",
      },
    };
    renderHomeInfraPage(
      computeRoot,
      { generatedAt: "2026-12-11T00:01:00Z", homeInfra: sampleComputeView },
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
        userSortBy: "ai",
        showFriendDevices: true,
        showTenantAccess: false,
        newTokenPlaintext: null,
        notice: "",
      },
      buildDateSeries,
      {
        onStateChange: () => {},
        onTestAlert: async () => {},
      },
    );
    expect(computeRoot.innerHTML).toContain("Public Inference Service");
    expect(computeRoot.innerHTML).toContain("Writable Free");
    expect(computeRoot.innerHTML).toContain("Local Scratch High-Watermark");
    expect(computeRoot.innerHTML).toContain("ssh lab-compute-gpu-01");
    expect(computeRoot.innerHTML).not.toMatch(CJK_RE);

    // AutoCast view (populated)
    const acRoot = new MockElement() as unknown as HTMLElement;
    const sampleAc: AutoCastView = {
      ownerEmail: "ops@example.com",
      overallState: "operational",
      headline: "双端全量零差额对齐 · 12 季 72 集全部线上核验通过",
      subheadline: "本机封存与线上台账 SHA-256 100% 一致 · 零重复笔记 · 另有 2 季（12 集）在研规划中",
      staleRunningMinutes: 20,
      prodSyncMinutes: 2.4,
      pubSyncMinutes: 3.1,
      production: {
        receivedAt: "2026-12-11T00:00:00Z",
        collectorHost: "mac-studio",
        collectedAt: "2026-12-11T00:00:00Z",
        summary: {
          totalSeries: 12,
          totalPlannedEpisodes: 72,
          totalSealedEpisodes: 72,
          papercutSeries: 12,
          papercutEpisodes: 72,
          t1VividEpisodes: 0,
          collageEpisodes: 0,
          catalogCheckOk: true,
          qualityDebtCount: 0,
          latestWaveQaAvg: 48.6,
        },
        series: [],
      },
      publish: {
        receivedAt: "2026-12-11T00:00:00Z",
        collectorHost: "mac-mini",
        collectedAt: "2026-12-11T00:00:00Z",
        account: { name: "Lab Official", uid: "u-demo", inventoryTotal: 75 },
        runner: { state: "idle", logTail: [] },
        gates: {
          screenLocked: true,
          caffeinateActive: true,
          opencliDaemonActive: true,
          batchLockHeld: false,
          queuePaused: false,
          diskFreeGib: 128,
          diskUsedPct: 42,
          load1: 1.1,
        },
        queues: {
          pendingFirstPublishCount: 0,
          pendingFirstPublishAuthorized: true,
          pendingUpdatesCount: 0,
          pendingFirstPublishItems: [],
          pendingUpdatesItems: [],
        },
        ledgerSummary: {
          totalLiveRows: 72,
          verifiedRows: 72,
          papercutLiveRows: 72,
          collageLiveRows: 0,
          dupNotes: 0,
          dupEpisodes: 0,
          unresolvedTasks: 0,
          failedTasksRecent: 0,
        },
        ledgerEntries: [],
        metrics: {
          refreshedAt: "2026-12-11T00:00:00Z",
          accountNotesTotal: 75,
          ledgerMatchedNotes: 72,
          totalViews: 185400,
          totalCollects: 24100,
          totalLikes: 19200,
          totalComments: 920,
          totalShares: 4300,
          totalRiseFans: 3100,
          seriesMetrics: [],
          topEpisodes: [],
        },
      },
      funnel: {
        totalSeries: 12,
        graduatedSeriesCount: 12,
        plannedEpisodes: 72,
        sealedEpisodes: 72,
        papercutSealedEpisodes: 72,
        papercutLiveEpisodes: 72,
        stagedPendingPublishEpisodes: 0,
        liveTotalEpisodes: 72,
        liveAlignedEpisodes: 72,
        liveOutdatedEpisodes: 0,
        localOnlyEpisodes: 0,
        planningSeriesCount: 2,
        planningEpisodesCount: 12,
      },
      reconciledSeries: [],
      upgradeCandidates: [],
      history: [
        {
          dayUtc: "2026-12-11",
          sealedEpisodes: 72,
          liveTotalEpisodes: 72,
          liveAlignedEpisodes: 72,
          papercutLiveEpisodes: 72,
          totalViews: 185400,
          totalCollects: 24100,
          totalRiseFans: 3100,
        },
      ],
      deadman: {
        status: "ok",
        reason: null,
        alertSince: null,
        lastAlertAt: null,
        lastRecoveryAt: null,
        recentEvents: [],
      },
    };
    renderAutoCastPage(
      acRoot,
      { generatedAt: "2026-12-11T00:01:00Z", autoCast: sampleAc },
      { filter: "delivered", search: "", selectedEpisodeKey: null, showPendingQueues: false, notice: "" },
      { onStateChange: () => {}, onTestAlert: async () => {} },
    );
    expect(acRoot.innerHTML.length).toBeGreaterThan(800);
    expect(acRoot.innerHTML).not.toMatch(CJK_RE);

    renderAutoCastPage(
      acRoot,
      { generatedAt: "2026-12-11T00:01:00Z", autoCast: sampleAc },
      {
        filter: "delivered",
        search: "",
        selectedEpisodeKey: null,
        showPendingQueues: false,
        notice: "",
        viewMode: "factory",
        liveTransport: "cloud_pulse",
      },
      { onStateChange: () => {}, onTestAlert: async () => {} },
    );
    expect(acRoot.innerHTML).toContain("7 Production Steps Live Status");
    expect(acRoot.innerHTML).toContain("3 · Live Note Swaps");
    expect(acRoot.innerHTML).not.toMatch(CJK_RE);

    const populatedFactoryAc: AutoCastView = {
      ...sampleAc,
      liveFloor: {
        schema: "opl.autocast_live_floor.v1",
        collectorHost: "OPL-WS-FLEET",
        collectedAt: "2026-12-11T00:00:55Z",
        receivedAt: "2026-12-11T00:00:56Z",
        activeWorkCount: 2,
        guardian: {
          online: true,
          vaultMounted: true,
          uptimeSeconds: 3650,
          managedPoolsTotal: 6,
          poolsRunning: 4,
          poolsCompleted: 2,
          totalAutoHeals: 1,
        },
        workloads: {
          remake: {
            total: 337,
            completed: 264,
            inFlight: 2,
            remaining: 73,
            etaLabel: "预计今晚 22:15 全部重做完",
            etaLabelEn: "Est. finish 22:15 CST",
            reason: "重做原因：升级早期偏静态画面",
            reasonEn: "Upgrading legacy static visuals",
            subItems: ["人类学家 画面升级：168 / 200"],
            subItemsEn: ["Anthropologist visual upgrade: 168 / 200"],
          },
          newProd: {
            total: 379,
            completed: 282,
            inFlight: 0,
            remaining: 97,
            etaLabel: "神话隐喻 14 季 84 集已完工",
            etaLabelEn: "All 14 Mythology seasons finished",
            note: "多主题长线制作",
            noteEn: "Multi-season thematic roadmap",
          },
          inPlaceUpdate: {
            total: 574,
            completed: 220,
            readyOnVault: 205,
            inFlight: 1,
            remaining: 354,
            etaLabel: "后台持续替换中",
            etaLabelEn: "Swapping in background",
            note: "保留原笔记点赞收藏",
            noteEn: "Keeps likes & saves",
          },
          newPublish: {
            totalQueued: 589,
            dailyQuotaPerAccount: 50,
            activeAccounts: 2,
            nextWindowIso: "2026-12-12T00:06:30+08:00",
            nextWindowLabel: "今晚 00:06 自动开闸",
            nextWindowLabelEn: "00:06 CST auto-publish",
          },
        },
        stages: [
          {
            id: "S4",
            index: 4,
            name: "④ 渲染动画画面",
            nameEn: "4 · Render Animation",
            activeCount: 2,
            completedToday: 264,
            capacitySlots: 13,
            detail: "三机并行渲染",
            detailEn: "3-machine parallel render",
            sampleEpisodes: ["《城市与街巷》第02集"],
            sampleEpisodesEn: ["Urban Space S01 · Ep 02"],
          },
        ],
        nodes: [
          {
            nodeId: "WS-4090",
            title: "4090 工作站",
            titleEn: "RTX 4090 Workstation",
            role: "主力配音与渲染",
            roleEn: "Primary voiceover & render",
            chipLabel: "RTX 4090",
            online: true,
            state: "operational",
            busySlots: 1,
            totalSlots: 6,
            activeTaskSummary: "正在跑 1 集动画渲染",
            activeTaskSummaryEn: "Rendering 1 episode",
            slotLabels: ["工位 1"],
            slotItems: [
              {
                slotLabel: "工位 1",
                slotLabelEn: "Slot 1",
                busy: true,
                accountLabel: "旅行中的人类学家",
                accountLabelEn: "Traveling Anthropologist",
                episodeTitle: "《城市与街巷》第02集",
                episodeTitleEn: "Urban Space S01 · Ep 02",
                actionLabel: "④ 渲染动画画面",
                actionLabelEn: "4 · Render Animation",
                startedAt: "2026-12-11T00:00:10Z",
                elapsedSec: 45,
              },
            ],
          },
        ],
        workerPools: [],
        activeEpisodes: [
          {
            key: "ta:urban_s01:02",
            accountId: "traveling-anthropologist",
            accountLabel: "旅行中的人类学家",
            accountLabelEn: "Traveling Anthropologist",
            seriesTitle: "《城市与街巷》",
            seriesTitleEn: "Urban Space S01",
            episodeTitle: "第02集 · 泻湖木桩",
            episodeTitleEn: "Ep 02 · Lagoon Piles",
            category: "remake",
            nodeId: "WS-4090",
            machineLabel: "4090 工作站",
            machineLabelEn: "RTX 4090 Workstation",
            stageIndex: 4,
            stageId: "S4",
            stepLabel: "④ 渲染动画画面",
            stepLabelEn: "4 · Render Animation",
            status: "running",
            startedAt: "2026-12-11T00:00:10Z",
            heartbeatAgeSec: 45,
            detail: "正在逐帧合成动画画面",
            detailEn: "Rendering 24fps animation frames",
          },
        ],
      },
    };
    renderAutoCastPage(
      acRoot,
      { generatedAt: "2026-12-11T00:01:00Z", autoCast: populatedFactoryAc },
      {
        filter: "delivered",
        search: "",
        selectedEpisodeKey: null,
        showPendingQueues: false,
        notice: "",
        viewMode: "factory",
        liveTransport: "local_sse",
      },
      { onStateChange: () => {}, onTestAlert: async () => {} },
    );
    expect(acRoot.innerHTML).toContain("Urban Space S01");
    expect(acRoot.innerHTML).toContain("data-live-elapsed-since=");
    expect(acRoot.innerHTML).toContain("data-live-countdown-to=");
    expect(acRoot.innerHTML).not.toMatch(CJK_RE);

    expect(localizeDynamicText("连续 3 次探活未通过（HTTP 502），已触发异常告警。")).toContain(
      "3 consecutive probes failed",
    );
  });
});
