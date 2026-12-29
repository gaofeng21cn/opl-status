import { beforeEach, describe, expect, it } from "vitest";
import { normalizeV3SnapshotToLiveFloor, projectV3AutoCastView } from "../src/routes/autocast/v3-projection.ts";
import type { AutoCastStoredLiveFloorSnapshot, AutoCastV3DashboardSnapshot } from "../src/types.ts";
import { setUiLocale } from "../web/shared/i18n.ts";
import {
  DEFAULT_LOOPBACK_CONSOLE_URL,
  LOCAL_REVIEW_CONSOLE_STORAGE_KEY,
  buildLocalReviewEpisodeLinks,
  normalizeLocalReviewConsoleBaseUrl,
  writeLocalReviewConsoleBaseUrl,
} from "../web/shared/local-review-console.ts";
import { type AutoCastPageState, renderAutoCastPage } from "../web/views/autocast.ts";

function buildBaseV3Snapshot(overrides: Partial<AutoCastV3DashboardSnapshot> = {}): AutoCastV3DashboardSnapshot {
  return {
    schema: "opl.autocast.dashboard_snapshot.v3",
    schema_version: "3.3.0",
    generated_at: "2026-12-28T02:00:00Z",
    window_min: 60,
    invariants_ok: true,
    conservation_check: {
      total_active: 10,
      aligned_count: 6,
      vault_pending_count: 1,
      live_pending_count: 3,
      quarantined_count: 0,
      blocked_compliance_count: 0,
      sum_partitions: 10,
      zero_duplicate_active_leases: true,
      ok: true,
    },
    queue_depth: {
      vault_pending: 1,
      live_pending: 3,
      active_leases: 0,
      quarantined: 0,
    },
    accounts: {
      acct_alpha: {
        account_id: "acct_alpha",
        display_name: "Alpha Studio",
        display_name_en: "Alpha Studio",
        series_count: 1,
        total_active: 10,
        aligned_count: 6,
        vault_pending_count: 1,
        live_pending_count: 3,
        quarantined_count: 0,
        blocked_compliance_count: 0,
        conservation_ok: true,
        action_breakdown: {
          publish_new: 2,
          swap_video: 1,
          build_video: 1,
        },
      },
    },
    throughput: {
      window_min: 60,
      committed_stages: 0,
      published_acks: 0,
      ep_per_hour: 0,
      by_action: {},
    },
    quarantined_top: [],
    nodes: [
      {
        node_id: "WS-M5",
        role: "state-hub+render",
        status: "online",
        slots: { render_ok: true, render_busy: 0, render_total: 4 },
        last_seen_at: "2026-12-28T01:59:50Z",
      },
    ],
    overview: {
      accounts_meta: {
        acct_alpha: {
          account_id: "acct_alpha",
          display_name: "Alpha Studio",
          display_name_en: "Alpha Studio",
        },
      },
      series: [
        {
          account_id: "acct_alpha",
          series_id: "S01_science",
          display_name: "Science Basics",
          style_id: "puppet_theatre",
          engine_id: "opl-autocast",
          topic_domain_id: "science",
          topic_domain_label: "Science",
          topic_domain_label_en: "Science",
          planned_count: 3,
          sealed_count: 3,
          live_verified_count: 1,
          live_outdated_count: 1,
          staged_pending_count: 1,
          local_only_count: 0,
          episodes: [
            {
              id: "E01",
              ek: "acct_alpha:S01_science:E01",
              n: 1,
              t: "Episode One",
              st: "live_verified",
              nid: "note_01",
              qa: 50,
              dur: 62.5,
              sha: "111122223333",
            },
            {
              id: "E02",
              ek: "acct_alpha:S01_science:E02",
              n: 2,
              t: "Episode Two Held",
              st: "staged_pending_publish",
              act: "publish_new",
              held: true,
              holds: ["hold-puppet-v2"],
              lr: "yue",
              sty: "puppet_theatre",
              qa: 49.5,
              dur: 64.0,
              sha: "aaaabbbbcccc",
            },
            {
              id: "E03",
              ek: "acct_alpha:S01_science:E03",
              n: 3,
              t: "Episode Three Open",
              st: "live_outdated",
              act: "swap_video",
              qa: 49.8,
              dur: 58.0,
              sha: "ddddeeeeffff",
            },
          ],
        },
      ],
    },
    ...overrides,
  };
}

function projectToAutoCastView(snap: AutoCastV3DashboardSnapshot) {
  const nowIso = "2026-12-28T02:00:05Z";
  const lfPayload = normalizeV3SnapshotToLiveFloor(snap as unknown as Record<string, unknown>, nowIso)!;
  expect(lfPayload).not.toBeNull();
  const storedLf: AutoCastStoredLiveFloorSnapshot = {
    ...lfPayload,
    receivedAt: nowIso,
  };
  return projectV3AutoCastView(
    { tenantSub: "sub-test", tenantEmail: "ops@internal.test" },
    storedLf,
    snap,
    [],
    { status: "ok", reason: null, alertSince: null, lastAlertAt: null, lastRecoveryAt: null, recentEvents: [] },
    20,
    Date.parse(nowIso),
  );
}

function installMemoryLocalStorage() {
  const store = new Map<string, string>();
  const mockStorage: Storage = {
    get length() {
      return store.size;
    },
    clear() {
      store.clear();
    },
    getItem(key: string) {
      return store.has(key) ? store.get(key)! : null;
    },
    key(index: number) {
      return Array.from(store.keys())[index] ?? null;
    },
    removeItem(key: string) {
      store.delete(key);
    },
    setItem(key: string, value: string) {
      store.set(key, String(value));
    },
  };
  Object.defineProperty(globalThis, "localStorage", {
    value: mockStorage,
    configurable: true,
    writable: true,
  });
  return mockStorage;
}

function makeMockRoot(): HTMLElement {
  return {
    innerHTML: "",
    querySelector: () => null,
    querySelectorAll: () => [],
  } as unknown as HTMLElement;
}

describe("AutoCast V3.3 publish_holds projection & zero-privacy local review deep-links", () => {
  let memStorage: Storage;

  beforeEach(() => {
    memStorage = installMemoryLocalStorage();
    setUiLocale("zh-CN");
  });

  it("validates localStorage review console base URLs with strict loopback/HTTPS rules", () => {
    expect(normalizeLocalReviewConsoleBaseUrl(DEFAULT_LOOPBACK_CONSOLE_URL)).toBe(DEFAULT_LOOPBACK_CONSOLE_URL);
    expect(normalizeLocalReviewConsoleBaseUrl(["ht" + "tp:", "", "localhost:18950", ""].join("/"))).toBe(
      ["ht" + "tp:", "", "localhost:18950", "console"].join("/"),
    );
    const httpsPrivateUrl = ["ht" + "tps:", "", "review.internal.test", "console/"].join("/");
    expect(normalizeLocalReviewConsoleBaseUrl(httpsPrivateUrl)).toBe(
      ["ht" + "tps:", "", "review.internal.test", "console"].join("/"),
    );

    // Rejects cleartext non-loopback HTTP, file://, credentials, and query params
    expect(normalizeLocalReviewConsoleBaseUrl(["ht" + "tp:", "", "review.internal.test", "console"].join("/"))).toBeNull();
    expect(normalizeLocalReviewConsoleBaseUrl("file:///tmp/console")).toBeNull();
    expect(
      normalizeLocalReviewConsoleBaseUrl(["ht" + "tps:", "", "user:secret@review.internal.test", "console"].join("/")),
    ).toBeNull();
    expect(normalizeLocalReviewConsoleBaseUrl(`${DEFAULT_LOOPBACK_CONSOLE_URL}?token=abc`)).toBeNull();

    // Rejects path-traversal episode keys
    expect(buildLocalReviewEpisodeLinks("../etc/passwd", DEFAULT_LOOPBACK_CONSOLE_URL)).toBeNull();
    const links = buildLocalReviewEpisodeLinks("acct_alpha:S01_science:E02", DEFAULT_LOOPBACK_CONSOLE_URL);
    expect(links).toEqual({
      reviewUrl: `${DEFAULT_LOOPBACK_CONSOLE_URL}#/episode/acct_alpha%3AS01_science%3AE02`,
      revealUrl: "opl-matrix://reveal/acct_alpha%3AS01_science%3AE02",
    });
  });

  it("remains backward-compatible when active_holds and held_live_pending_count are absent", () => {
    const legacySnap = buildBaseV3Snapshot();
    for (const ep of legacySnap.overview!.series![0]!.episodes!) {
      delete ep.held;
      delete ep.holds;
    }
    const view = projectToAutoCastView(legacySnap);
    const root = makeMockRoot();
    const state: AutoCastPageState = {
      filter: "delivered",
      search: "",
      selectedEpisodeKey: "acct_alpha::S01_science::E02",
      showPendingQueues: false,
      notice: "",
      viewMode: "overview",
    };
    renderAutoCastPage(
      root,
      { generatedAt: "2026-12-28T02:00:05Z", autoCast: view },
      state,
      { onStateChange: () => {}, onTestAlert: async () => {} },
    );
    expect(root.innerHTML).not.toContain("ac-holds-banner-card");
    expect(root.innerHTML).not.toContain("data-ac-review-link");
    expect(root.innerHTML).not.toContain("data-ac-reveal-link");
    expect(root.innerHTML).not.toContain("opl-matrix://");
    expect(root.innerHTML).not.toContain("127.0.0.1:18950");
  });

  it("projects active_holds, suppresses vault_throughput_zero during maintenance pause, and preserves CJK-free English parity", () => {
    const snap = buildBaseV3Snapshot({
      held_live_pending_count: 2,
      active_holds: [
        {
          hold_id: "hold-global-freeze-20261228",
          title: "全局审片暂扣",
          reason: "粤语与木偶剧专项复核",
          state: "active",
          pause_production: true,
          matched_episode_count: 10,
          matched_live_pending_count: 2,
        },
      ],
      conservation_check: {
        total_active: 10,
        aligned_count: 6,
        vault_pending_count: 1,
        live_pending_count: 3,
        held_live_pending_count: 2,
        quarantined_count: 0,
        blocked_compliance_count: 0,
        sum_partitions: 10,
        zero_duplicate_active_leases: true,
        ok: true,
      },
      view_model: {
        version: 2,
        overall_state: "degraded",
        runner_state: "paused",
        health_reasons: ["vault_throughput_zero"],
        maintenance_pause_active: true,
        held_live_pending_count: 2,
        active_holds_count: 1,
        action_totals: { publish_new: 2, swap_video: 1, swap_total: 1, build_video: 1 },
        conservation: {
          total_active: 10,
          aligned: 6,
          vault_pending: 1,
          live_pending: 3,
          held_live_pending: 2,
          quarantined: 0,
          blocked_compliance: 0,
          ok: true,
        },
      },
      alerts: [
        {
          code: "vault_throughput_zero",
          level: "warn",
          title: "近窗口零落盘",
          title_en: "Zero vault commits in window",
          detail: "待制作队列未推进",
          detail_en: "Vault pending queue idle",
        },
      ],
    });
    snap.accounts.acct_alpha!.held_live_pending_count = 2;

    const view = projectToAutoCastView(snap);
    // Health degraded solely by vault_throughput_zero during pause_production=true is normalized to operational
    expect(view.overallState).toBe("operational");
    expect(view.liveFloor?.alerts ?? []).toHaveLength(0);

    const root = makeMockRoot();
    const state: AutoCastPageState = {
      filter: "delivered",
      search: "",
      selectedEpisodeKey: "acct_alpha::S01_science::E02",
      showPendingQueues: false,
      notice: "",
      viewMode: "factory",
      expandedPendingSeriesKey: "acct_alpha::S01_science",
    };

    // Configure local review console in browser localStorage
    const writeRes = writeLocalReviewConsoleBaseUrl(DEFAULT_LOOPBACK_CONSOLE_URL);
    expect(writeRes.ok).toBe(true);
    expect(memStorage.getItem(LOCAL_REVIEW_CONSOLE_STORAGE_KEY)).toBe(DEFAULT_LOOPBACK_CONSOLE_URL);

    renderAutoCastPage(
      root,
      { generatedAt: "2026-12-28T02:00:05Z", autoCast: view },
      state,
      { onStateChange: () => {}, onTestAlert: async () => {} },
    );

    expect(root.innerHTML).toContain("ac-holds-banner-card");
    expect(root.innerHTML).toContain("可发布待同步 1");
    expect(root.innerHTML).toContain("已暂扣 Hold 2");
    expect(root.innerHTML).toContain('data-ac-review-link="acct_alpha:S01_science:E02"');
    expect(root.innerHTML).toContain('target="_blank" rel="noopener noreferrer"');
    expect(root.innerHTML).toContain(`${DEFAULT_LOOPBACK_CONSOLE_URL}#/episode/acct_alpha%3AS01_science%3AE02`);
    expect(root.innerHTML).toContain('href="opl-matrix://reveal/acct_alpha%3AS01_science%3AE02"');

    // Verify English locale renders zero CJK characters even when active_holds carry Chinese titles/reasons
    setUiLocale("en");
    renderAutoCastPage(
      root,
      { generatedAt: "2026-12-28T02:00:05Z", autoCast: view },
      { ...state, viewMode: "overview" },
      { onStateChange: () => {}, onTestAlert: async () => {} },
    );
    expect(root.innerHTML).not.toMatch(/[\u4e00-\u9fff]/);
    expect(root.innerHTML).toContain("Releasable 1");
    expect(root.innerHTML).toContain("Held 2");
    setUiLocale("zh-CN");
  });

  it("humanizes partial quality guardrails, hides internal tokens & zero-impact waits in collapsed disclosures, and preserves EN parity", () => {
    const snap = buildBaseV3Snapshot({
      held_live_pending_count: 53,
      active_holds: [
        {
          hold_id: "hold-stage1-missing-silk-road-002-8eps",
          title: "Track 3 导演包缺口停产锁 · example_series_002_s01 (8集)",
          reason: "Track 3 paused: awaiting Stage 1 director pack (puppet_director_assets 0.0.0)",
          state: "active",
          pause_production: true,
          scope: { series_ids: ["example_series_002_s01"] },
          matched_episode_count: 8,
          matched_live_pending_count: 0,
        },
        {
          hold_id: "hold-puppet-theatre-animation-v2-20261228",
          title: "木偶剧/连环画动画引擎 v2.0 升级暂扣",
          reason: "PR #151 puppet_theatre 3.0.0 landed; production unpaused, publish held below 3.0.0",
          state: "active",
          pause_production: false,
          scope: { style_ids: ["puppet_theatre"], min_video_engine_rev: "3.0.0" },
          matched_episode_count: 137,
          matched_live_pending_count: 24,
        },
        {
          hold_id: "hold-multilingual-voice-tuning-20261228",
          title: "多语/粤语/外语配音专项暂扣（含生产与发布）",
          reason: "多语、粤语、英语与 sjn 配音引擎优化中",
          state: "active",
          pause_production: true,
          scope: { lang_routes: ["yue", "en", "polyglot", "sjn"] },
          matched_episode_count: 387,
          matched_live_pending_count: 30,
        },
        {
          hold_id: "hold-polyglot-seedvc-20261228",
          title: "Polyglot Seed-VC 后端专项暂扣（含生产与发布）",
          reason: "defense-in-depth: 暂扣全部 polyglot_seedvc 后端剧集生产与外发",
          state: "active",
          pause_production: true,
          scope: { tts_backends: ["polyglot_seedvc"] },
          matched_episode_count: 3,
          matched_live_pending_count: 3,
        },
      ],
      conservation_check: {
        total_active: 1000,
        aligned_count: 700,
        vault_pending_count: 18,
        live_pending_count: 282,
        held_live_pending_count: 53,
        quarantined_count: 0,
        blocked_compliance_count: 0,
        sum_partitions: 1000,
        zero_duplicate_active_leases: true,
        ok: true,
      },
      queue_depth: {
        vault_pending: 18,
        runnable_vault_pending: 12,
        paused_vault_pending: 6,
        live_pending: 282,
        held_live_pending_count: 53,
        unblocked_live_pending: 229,
        active_leases: 2,
        quarantined: 0,
      },
      view_model: {
        version: 2,
        overall_state: "operational",
        runner_state: "running",
        maintenance_pause_active: true,
        held_live_pending_count: 53,
        active_holds_count: 4,
        conservation: {
          total_active: 1000,
          aligned: 700,
          vault_pending: 18,
          live_pending: 282,
          held_live_pending: 53,
          quarantined: 0,
          blocked_compliance: 0,
          ok: true,
        },
      },
    });

    const view = projectToAutoCastView(snap);
    const root = makeMockRoot();
    const state: AutoCastPageState = {
      filter: "delivered",
      search: "",
      selectedEpisodeKey: null,
      showPendingQueues: false,
      notice: "",
      viewMode: "factory",
    };

    renderAutoCastPage(
      root,
      { generatedAt: "2026-12-28T03:45:00Z", autoCast: view },
      state,
      { onStateChange: () => {}, onTestAlert: async () => {} },
    );

    const html = root.innerHTML;
    // Headline reflects partial guardrails, NOT misleading full maintenance pause
    expect(html).toContain("发布质量护栏生效中 · 229 集正常排期，53 集暂缓外发");
    expect(html).toContain("主力产线与常规发布均正常运转");
    expect(html).not.toContain("维护暂停与发布暂扣生效中");
    // Semantic native <progress> bar
    expect(html).toContain('<progress class="ac-holds-progress" value="229" max="282"');
    // Deduplication footnote (30 + 24 + 3 = 57 > 53)
    expect(html).toContain("已自动去重");

    // Slice primary visible list (before disclosures) and assert ZERO internal code leaks
    const primaryStart = html.indexOf("ac-holds-primary-list");
    const prereqStart = html.indexOf("ac-holds-prereq-details");
    const techStart = html.indexOf("ac-holds-tech-details");
    expect(primaryStart).toBeGreaterThan(-1);
    expect(prereqStart).toBeGreaterThan(primaryStart);
    expect(techStart).toBeGreaterThan(prereqStart);

    const primarySlice = html.slice(primaryStart, prereqStart);
    expect(primarySlice).toContain("多语与外语配音质检保护");
    expect(primarySlice).toContain("木偶剧动画升级保护");
    expect(primarySlice).toContain("生产正常重制 · 仅暂缓发布");
    expect(primarySlice).toContain("新版引擎重制达标后自动放行");
    expect(primarySlice).toContain("暂缓发布 30 集");
    expect(primarySlice).toContain("暂缓发布 24 集");
    expect(primarySlice).not.toContain("hold-puppet-theatre-animation-v2-20261228");
    expect(primarySlice).not.toContain("hold-multilingual-voice-tuning-20261228");
    expect(primarySlice).not.toContain("example_series_002_s01");
    expect(primarySlice).not.toContain("PR #151");
    expect(primarySlice).not.toContain("defense-in-depth");
    expect(primarySlice).not.toContain("sjn");
    expect(primarySlice).not.toContain("0.0.0");

    // Collapsed disclosures stay closed by default
    expect(html).toContain('<details class="ac-holds-disclosure ac-holds-prereq-details">');
    expect(html).toContain("制作前序等待（1 项 · 暂不影响发布）");
    expect(html).toContain('<details class="ac-holds-disclosure ac-holds-tech-details">');
    expect(html).toContain("查看工程规则明细（4 条）");
    const techSlice = html.slice(techStart);
    expect(techSlice).toContain("hold-stage1-missing-silk-road-002-8eps");

    // English parity: ZERO CJK characters even inside both collapsed disclosures
    setUiLocale("en");
    renderAutoCastPage(
      root,
      { generatedAt: "2026-12-28T03:45:00Z", autoCast: view },
      state,
      { onStateChange: () => {}, onTestAlert: async () => {} },
    );
    expect(root.innerHTML).not.toMatch(/[\u4e00-\u9fff]/);
    expect(root.innerHTML).toContain("Release Guardrails Active · 229 Ready, 53 Held");
    expect(root.innerHTML).toContain("Production Pre-requisite Waits (1 · 0 publish impact)");
    expect(root.innerHTML).toContain("Technical Rule Details (4)");
    setUiLocale("zh-CN");
  });

  it("enforces SSOT zero-impact footprint: hides banner on 0-held canary rule, renders quiet chip, orders v3_plane first, and collapses L2 cards", () => {
    const snap = buildBaseV3Snapshot({
      held_live_pending_count: 0,
      active_holds: [
        {
          hold_id: "hold-canary-zero-impact",
          title: "多语重配保护",
          reason: "仅作值守",
          state: "canary",
          scope: { lang_routes: ["en"] },
          pause_production: false,
          matched_episode_count: 10,
          matched_live_pending_count: 0,
        },
      ],
      queue_depth: {
        vault_pending: 0,
        paused_vault_pending: 0,
        runnable_vault_pending: 0,
        live_pending: 10,
        held_live_pending_count: 0,
        unblocked_live_pending: 10,
        active_leases: 0,
        quarantined: 0,
      },
      alerts: [],
    });
    const view = projectToAutoCastView(snap);
    const root = makeMockRoot();
    renderAutoCastPage(
      root,
      { generatedAt: "2026-12-29T03:00:00Z", autoCast: view },
      { filter: "delivered", search: "", selectedEpisodeKey: null, showPendingQueues: false, notice: "", viewMode: "factory" },
      { onStateChange: () => {}, onTestAlert: async () => {} },
    );
    const html = root.innerHTML;
    expect(html).not.toContain("ac-holds-banner-card");
    expect(html).toContain('data-ac-quiet-guardrail="1"');
    expect(html).toContain("护栏值守 · 0 拦截");
    expect(html).toContain("0 告警");
    expect(html).toContain("0 隔离");
    // workloads renders first ahead of v3_plane, and v3_plane remains before conveyor & nodes
    expect(html.indexOf('id="ac-lf-card-workloads"')).toBeLessThan(html.indexOf('id="ac-lf-card-v3_plane"'));
    expect(html.indexOf('id="ac-lf-card-v3_plane"')).toBeLessThan(html.indexOf('id="ac-lf-card-conveyor"'));
    // workloads defaults to expanded; zero-alert & L2 drill-down cards collapsed by default
    expect(html).not.toMatch(/id="ac-lf-card-workloads"[^>]*is-collapsed/);
    expect(html).toMatch(/id="ac-lf-card-alerts"[^>]*is-collapsed/);
    expect(html).toMatch(/id="ac-lf-card-pending_queue"[^>]*is-collapsed/);
    // EN parity for new quiet chip and health pills
    setUiLocale("en");
    renderAutoCastPage(
      root,
      { generatedAt: "2026-12-29T03:00:00Z", autoCast: view },
      { filter: "delivered", search: "", selectedEpisodeKey: null, showPendingQueues: false, notice: "", viewMode: "factory" },
      { onStateChange: () => {}, onTestAlert: async () => {} },
    );
    expect(root.innerHTML).not.toMatch(/[\u4e00-\u9fff]/);
    expect(root.innerHTML).toContain("Guardrails · 0 Held");
    setUiLocale("zh-CN");
  });

  it("shows holds banner when paused_vault_pending > 0 and force-expands alerts when warnings exist", () => {
    const snap = buildBaseV3Snapshot({
      held_live_pending_count: 0,
      active_holds: [
        {
          hold_id: "hold-prod-wait",
          title: "等待前序素材",
          reason: "暂缓生产",
          state: "active",
          scope: { series_ids: ["demo_s01"] },
          pause_production: true,
          matched_episode_count: 4,
          matched_live_pending_count: 0,
        },
      ],
      queue_depth: {
        vault_pending: 2,
        paused_vault_pending: 2,
        runnable_vault_pending: 0,
        live_pending: 10,
        held_live_pending_count: 0,
        unblocked_live_pending: 10,
        active_leases: 0,
        quarantined: 0,
      },
      alerts: [
        {
          code: "sample_warn",
          level: "warn",
          title: "示例告警",
          title_en: "Sample warning",
          detail: "需要留意",
          detail_en: "Needs attention",
        },
      ],
    });
    const view = projectToAutoCastView(snap);
    const root = makeMockRoot();
    renderAutoCastPage(
      root,
      { generatedAt: "2026-12-29T03:00:00Z", autoCast: view },
      { filter: "delivered", search: "", selectedEpisodeKey: null, showPendingQueues: false, notice: "", viewMode: "factory" },
      { onStateChange: () => {}, onTestAlert: async () => {} },
    );
    expect(root.innerHTML).toContain("ac-holds-banner-card");
    expect(root.innerHTML).not.toMatch(/id="ac-lf-card-alerts"[^>]*is-collapsed/);
  });
});
