import { CAPABILITIES_CONFIG } from "../config/capabilities.config.ts";
import { INSTANCE_CONFIG } from "../config/instance.config.ts";
import type {
  AutoCastLiveFloorPayload,
  AutoCastStoredLiveFloorSnapshot,
  AutoCastView,
  HomeInfraView,
  SharedSpaceSummaryItem,
  TenantSpaceView,
} from "../src/types.ts";
import { initOplAppSwitcher } from "./brand-kit/opl-switcher.ts";
import type { HomeInfraPageState } from "./home-infra.ts";
import { buildDateSeries, deliveryStatusMeta, esc, fmtRelativeSync } from "./shared/format.ts";
import { initOplLangToggle, pickLocale, tr } from "./shared/i18n.ts";
import { initThemeToggle } from "./shared/theme.ts";
import { initTooltipController } from "./shared/tooltip.ts";
import { buildTopbarNavHtml, NAV_LOCK_ICON_SVG } from "./shared/topbar-nav.ts";
import { createStatusLoader } from "./shared/status-loader.ts";
import type { ActiveView, StatusResponse } from "./shared/types.ts";
import type { createAlertsController } from "./views/alerts-config.ts";
import type { AutoCastPageState } from "./views/autocast.ts";
import type { CloudTopologyState } from "./views/cloud-topology.ts";
import { renderStatusDashboardView, type CloudTopologyModule } from "./views/status-dashboard.ts";

type HomeInfraModule = typeof import("./home-infra.ts");
type AutoCastModule = typeof import("./views/autocast.ts");
type AlertsModule = typeof import("./views/alerts-config.ts");
type AlertsController = ReturnType<typeof createAlertsController>;
type RouteCssBundleKey = "topology" | "homeInfra" | "autocast";

const routeCssPromises = new Map<RouteCssBundleKey, Promise<void>>();

function ensureRouteStylesheet(bundle: RouteCssBundleKey): Promise<void> {
  const existing = routeCssPromises.get(bundle);
  if (existing) return existing;
  if (typeof document === "undefined" || typeof document.createElement !== "function") {
    return Promise.resolve();
  }
  const coreLink = document.getElementById("opl-core-css") as HTMLLinkElement | null;
  const href =
    bundle === "topology"
      ? coreLink?.dataset.cssTopology
      : bundle === "homeInfra"
        ? coreLink?.dataset.cssHomeInfra
        : coreLink?.dataset.cssAutocast;
  if (!href || !document.head) {
    return Promise.resolve();
  }
  const promise = new Promise<void>((resolve) => {
    const link = document.createElement("link");
    link.rel = "stylesheet";
    link.href = href;
    let settled = false;
    const finish = () => {
      if (settled) return;
      settled = true;
      resolve();
    };
    const fallbackTimer = window.setTimeout(finish, 1500);
    link.addEventListener("load", () => {
      window.clearTimeout(fallbackTimer);
      finish();
    });
    link.addEventListener("error", () => {
      window.clearTimeout(fallbackTimer);
      routeCssPromises.delete(bundle);
      finish();
    });
    document.head.appendChild(link);
  });
  routeCssPromises.set(bundle, promise);
  return promise;
}

let cloudTopoModPromise: Promise<CloudTopologyModule> | null = null;
let cloudTopoModCached: CloudTopologyModule | null = null;
let homeInfraModPromise: Promise<HomeInfraModule> | null = null;
let homeInfraModCached: HomeInfraModule | null = null;
let autoCastModPromise: Promise<AutoCastModule> | null = null;
let autoCastModCached: AutoCastModule | null = null;
let alertsModPromise: Promise<AlertsModule> | null = null;
let idlePrefetchScheduled = false;

function loadCloudTopologyMod(): Promise<CloudTopologyModule> {
  if (cloudTopoModCached) return Promise.resolve(cloudTopoModCached);
  if (!cloudTopoModPromise) {
    cloudTopoModPromise = Promise.all([import("./views/cloud-topology.ts"), ensureRouteStylesheet("topology")])
      .then(([mod]) => {
        cloudTopoModCached = mod;
        return mod;
      })
      .catch((err) => {
        cloudTopoModPromise = null;
        throw err;
      });
  }
  return cloudTopoModPromise;
}

function loadHomeInfraMod(): Promise<HomeInfraModule> {
  if (homeInfraModCached) return Promise.resolve(homeInfraModCached);
  if (!homeInfraModPromise) {
    homeInfraModPromise = Promise.all([
      import("./home-infra.ts"),
      ensureRouteStylesheet("topology"),
      ensureRouteStylesheet("homeInfra"),
    ])
      .then(([mod]) => {
        homeInfraModCached = mod;
        return mod;
      })
      .catch((err) => {
        homeInfraModPromise = null;
        throw err;
      });
  }
  return homeInfraModPromise;
}

function loadAutoCastMod(): Promise<AutoCastModule> {
  if (autoCastModCached) return Promise.resolve(autoCastModCached);
  if (!autoCastModPromise) {
    autoCastModPromise = Promise.all([import("./views/autocast.ts"), ensureRouteStylesheet("autocast")])
      .then(([mod]) => {
        autoCastModCached = mod;
        return mod;
      })
      .catch((err) => {
        autoCastModPromise = null;
        throw err;
      });
  }
  return autoCastModPromise;
}

function loadAlertsMod(): Promise<AlertsModule> {
  if (!alertsModPromise) {
    alertsModPromise = import("./views/alerts-config.ts").catch((err) => {
      alertsModPromise = null;
      throw err;
    });
  }
  return alertsModPromise;
}

function scheduleSignedInChunkPrefetch(data: StatusResponse): void {
  if (!data.authenticated || idlePrefetchScheduled || typeof window === "undefined") return;
  idlePrefetchScheduled = true;
  const runPrefetch = () => {
    void loadHomeInfraMod().catch(() => {});
    if (data.privateSpacesSummary?.autoCast || data.autoCast) {
      void loadAutoCastMod().catch(() => {});
    }
    if (data.isAdmin !== false) {
      void loadAlertsMod().catch(() => {});
    }
  };
  const ric = (window as unknown as { requestIdleCallback?: (cb: () => void, opts?: { timeout: number }) => void })
    .requestIdleCallback;
  if (typeof ric === "function") {
    ric(runPrefetch, { timeout: 2600 });
  } else {
    window.setTimeout(runPrefetch, 1400);
  }
}

function parseViewFromLocation(): ActiveView {
  const path = window.location.pathname.replace(/\/+$/, "") || "/";
  const hash = window.location.hash;
  if (path === "/spaces/new" || hash === "#new-space") return "new-space";
  const spaceMatch = /^\/spaces\/([a-zA-Z0-9_-]+)$/.exec(path);
  if (spaceMatch) return `space:${spaceMatch[1]!.toLowerCase()}`;
  if (path === "/fleet" || hash === "#fleet") return "fleet";
  if (path === "/home-infra" || hash === "#home-infra") return "home-infra";
  if (path === "/autocast" || hash === "#autocast") return "autocast";
  if (path === "/alerts" || hash === "#alerts") return "alerts";
  return "status";
}

function pathForView(view: ActiveView): string {
  if (view === "new-space") return "/spaces/new";
  if (view.startsWith("space:")) return `/spaces/${view.slice(6)}`;
  if (view === "fleet") return "/fleet";
  if (view === "home-infra") return "/home-infra";
  if (view === "autocast") return "/autocast";
  if (view === "alerts") return "/alerts";
  return "/";
}

let currentDays: 30 | 90 = 90;
let userPinnedDays = false;
let currentView: ActiveView = parseViewFromLocation();
let currentData: StatusResponse | null = null;
let dashboardNotice = "";
let lastStatusFetchAt = 0;
let viewRenderSeq = 0;
const statusLoader = createStatusLoader();

function readSavedTopoCollapsed(): boolean {
  try {
    return typeof localStorage !== "undefined" && localStorage.getItem("opl_status_cloud_topo_collapsed_v1") === "1";
  } catch {
    return false;
  }
}

const expandedPanels = new Set<string>();
const cloudTopoState: CloudTopologyState = {
  selectedNodeId: null,
  zoom: "fit",
  collapsed: readSavedTopoCollapsed(),
  inspectorOpen: false,
  fullscreen: false,
};

function readSavedTabOrder(): string[] {
  try {
    const raw = window.localStorage.getItem("opl_status_home_tab_order_v1");
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.filter((x): x is string => typeof x === "string") : [];
  } catch {
    return [];
  }
}

function readSavedComputeFoldOpen(): boolean | undefined {
  try {
    const raw = window.localStorage.getItem("opl_status_compute_fold_open_v1");
    if (raw === "1") return true;
    if (raw === "0") return false;
    return undefined;
  } catch {
    return undefined;
  }
}

function makeFreshInfraPageState(tabOrder: string[] = []): HomeInfraPageState {
  return {
    activeTab: "home",
    tabOrder,
    tabReorderMode: false,
    selectedNodeId: null,
    expandedGroups: new Set<string>(),
    layoutMode: "auto",
    inspectorOpen: false,
    fullscreen: false,
    zoom: "fit",
    domainFilter: "all",
    computeFoldOpen: readSavedComputeFoldOpen(),
    showFriendDevices: false,
    showTenantAccess: false,
    newTokenPlaintext: null,
    notice: "",
  };
}

const homeInfraState: HomeInfraPageState = makeFreshInfraPageState(readSavedTabOrder());
const sharedSpaceViews = new Map<string, HomeInfraView>();
const sharedSpaceStates = new Map<string, HomeInfraPageState>();
const sharedSpaceErrors = new Map<string, { status: number; message: string }>();
let newSpaceFormNotice = "";
let privateMenuOpen = false;
let accountMenuOpen = false;

import { resolveAutoCastViewPlugin } from "./views/autocast-view-registry.ts";

function parseInitialAutoCastMode(): string {
  try {
    const viewParam = new URLSearchParams(window.location.search).get("view");
    return resolveAutoCastViewPlugin(viewParam).id;
  } catch {
    return "overview";
  }
}

const autoCastState: AutoCastPageState = {
  filter: "delivered",
  search: "",
  selectedEpisodeKey: null,
  showPendingQueues: false,
  notice: "",
  selectedAccountId: null,
  selectedTopicDomainId: null,
  topicSort: "inventory",
  viewMode: parseInitialAutoCastMode(),
  liveTransport: "snapshot",
  liveCategoryFilter: null,
  liveStageFilter: null,
  liveNodeFilter: null,
  selectedLiveEpisodeKey: null,
  liveScheduleAccountFilter: null,
  expandedScheduleDayKey: null,
  liveAlertsEnabled: (() => {
    try {
      return typeof localStorage !== "undefined" && localStorage.getItem("opl-autocast-live-alerts") === "1";
    } catch {
      return false;
    }
  })(),
  factoryCardOrder: (() => {
    try {
      if (typeof localStorage === "undefined") return undefined;
      const raw = localStorage.getItem("opl-autocast-factory-order-v1");
      if (!raw) return undefined;
      const parsed = JSON.parse(raw);
      return Array.isArray(parsed) && parsed.every((x) => typeof x === "string") ? parsed : undefined;
    } catch {
      return undefined;
    }
  })(),
  factoryCollapsedCards: (() => {
    try {
      if (typeof localStorage === "undefined") return undefined;
      const raw = localStorage.getItem("opl-autocast-factory-collapsed-v1");
      if (!raw) return undefined;
      const parsed = JSON.parse(raw);
      return Array.isArray(parsed) && parsed.every((x) => typeof x === "string") ? parsed : undefined;
    } catch {
      return undefined;
    }
  })(),
};

const pageShell = document.querySelector<HTMLElement>(".page-shell");
const brandHomeLink = document.getElementById("brand-home-link");
const topbarNav = document.getElementById("topbar-nav");
const appRoot = document.getElementById("app-root")!;
const authControls = document.getElementById("auth-controls")!;
const footerUpdated = document.getElementById("last-updated-footer")!;
const footerPulseDot = document.getElementById("footer-pulse-dot");
const footerAuthSlot = document.getElementById("footer-auth-slot");
const tooltipEl = document.getElementById("bar-tooltip")!;
const themeToggle = document.getElementById("theme-toggle") as HTMLButtonElement;
const langToggle = document.getElementById("lang-toggle") as HTMLButtonElement | null;

function clampPopoverMenuToViewport(menu: HTMLElement | null | undefined): void {
  if (!menu || menu.hidden || typeof window === "undefined") return;
  menu.style.transform = "";
  const vw = document.documentElement.clientWidth || window.innerWidth;
  if (!vw) return;
  const pad = 8;
  const rect = menu.getBoundingClientRect();
  let shiftX = 0;
  if (rect.right > vw - pad) {
    shiftX = vw - pad - rect.right;
  }
  if (rect.left + shiftX < pad) {
    shiftX = pad - rect.left;
  }
  if (Math.abs(shiftX) > 0.5) {
    menu.style.transform = `translateX(${Math.round(shiftX)}px)`;
  }
}

function clampAllOpenTopbarPopovers(): void {
  clampPopoverMenuToViewport(topbarNav?.querySelector<HTMLElement>(".nav-dropdown-menu"));
  clampPopoverMenuToViewport(authControls.querySelector<HTMLElement>(".account-menu"));
  clampPopoverMenuToViewport(document.querySelector<HTMLElement>(".opl-switcher__panel"));
}

function setPrivateMenuOpenState(nextOpen: boolean): void {
  privateMenuOpen = nextOpen;
  if (nextOpen && accountMenuOpen) {
    setAccountMenuOpenState(false);
  }
  const wrap = topbarNav?.querySelector<HTMLElement>("[data-private-nav-dropdown]");
  const btn = wrap?.querySelector<HTMLButtonElement>("[data-private-menu-toggle]");
  const menu = wrap?.querySelector<HTMLElement>(".nav-dropdown-menu");
  if (wrap) wrap.classList.toggle("is-open", nextOpen);
  if (btn) btn.setAttribute("aria-expanded", nextOpen ? "true" : "false");
  if (menu) {
    menu.hidden = !nextOpen;
    if (nextOpen) clampPopoverMenuToViewport(menu);
    else menu.style.transform = "";
  }
}

function setAccountMenuOpenState(nextOpen: boolean): void {
  accountMenuOpen = nextOpen;
  if (nextOpen && privateMenuOpen) {
    setPrivateMenuOpenState(false);
  }
  const wrap = authControls.querySelector<HTMLElement>("[data-account-dropdown]");
  const btn = wrap?.querySelector<HTMLButtonElement>("[data-account-menu-toggle]");
  const menu = wrap?.querySelector<HTMLElement>(".account-menu");
  if (wrap) wrap.classList.toggle("is-open", nextOpen);
  if (btn) btn.setAttribute("aria-expanded", nextOpen ? "true" : "false");
  if (menu) {
    menu.hidden = !nextOpen;
    if (nextOpen) clampPopoverMenuToViewport(menu);
    else menu.style.transform = "";
  }
}

function syncInitialSkeletonCopy(): void {
  const skTitle = document.getElementById("skeleton-title");
  if (skTitle) skTitle.textContent = tr("正在同步服务状态…", "Syncing service status…");
  const skSub = document.getElementById("skeleton-sub");
  if (skSub) skSub.textContent = tr("实时可用性探测与历史运行趋势", "Real-time availability probes & uptime history");
  const footerEngine = document.getElementById("footer-engine");
  if (footerEngine && !currentData) {
    footerEngine.textContent = pickLocale(
      INSTANCE_CONFIG.brand.footerEngine.publicText,
      INSTANCE_CONFIG.brand.footerEngine.publicTextEn,
    );
  }
  if (!currentData && footerUpdated) {
    footerUpdated.textContent = tr("正在同步…", "Syncing…");
  }
}

let alertsControllerInstance: AlertsController | null = null;

async function getAlertsController(): Promise<AlertsController> {
  if (alertsControllerInstance) return alertsControllerInstance;
  const mod = await loadAlertsMod();
  if (!alertsControllerInstance) {
    alertsControllerInstance = mod.createAlertsController({
      appRoot,
      getCurrentData: () => currentData,
      getCurrentView: () => currentView,
      renderAuthControls,
      navigateToView: (view) => navigateToView(view),
    });
  }
  return alertsControllerInstance;
}

function renderChunkLoadingPlaceholder(text: string, kpiCount = 4): void {
  const cards = Array.from({ length: kpiCount })
    .map(
      () => `
      <div class="route-skeleton-card" aria-hidden="true">
        <span class="sk-bar sk-bar-sm"></span>
        <span class="sk-bar sk-bar-lg"></span>
        <span class="sk-bar sk-bar-md"></span>
      </div>`,
    )
    .join("");
  appRoot.innerHTML = `
    <div class="route-skeleton-wrap" role="status" aria-live="polite">
      <div class="route-skeleton-head">
        <span class="banner-sub" style="margin:0">${esc(text)}</span>
        <span class="sk-bar" style="width:92px"></span>
      </div>
      <div class="route-skeleton-kpis" style="grid-template-columns:repeat(${kpiCount},minmax(0,1fr))">${cards}</div>
      <div class="route-skeleton-panel" aria-hidden="true">
        <span class="sk-bar sk-bar-sm"></span>
        <span class="sk-bar" style="width:94%;height:14px"></span>
        <span class="sk-bar" style="width:86%;height:14px"></span>
        <span class="sk-bar" style="width:72%;height:14px"></span>
      </div>
    </div>
  `;
}

function renderChunkLoadError(titleText: string): void {
  appRoot.innerHTML = `<section class="banner banner-outage"><div class="banner-left"><span class="status-dot-wrap status-dot-wrap-outage"><span class="status-dot status-outage"></span></span><div><h1>${esc(titleText)}</h1><p class="banner-sub">${esc(tr("网络波动导致脚本分包未能下载，请点击刷新页面重试。", "Network glitch prevented module download. Refresh the page to retry."))}</p><button type="button" id="retry-chunk-reload-btn" class="btn btn-primary" style="margin-top:10px">${esc(tr("重新加载", "Reload"))}</button></div></div></section>`;
  document.getElementById("retry-chunk-reload-btn")?.addEventListener("click", () => window.location.reload());
}

function isSharedSpaceView(view: ActiveView): view is `space:${string}` {
  return view.startsWith("space:");
}

function syncChromeForView(): void {
  const isWide =
    currentView === "status" ||
    currentView === "fleet" ||
    currentView === "home-infra" ||
    currentView === "autocast" ||
    isSharedSpaceView(currentView);
  pageShell?.classList.toggle("page-shell-wide", isWide);
  document.body.classList.toggle("is-wide-view", isWide);
}

function loginHrefForCurrentView(baseLoginUrl: string): string {
  if (currentView === "status") return baseLoginUrl;
  const sep = baseLoginUrl.includes("?") ? "&" : "?";
  return `${baseLoginUrl}${sep}return_to=${encodeURIComponent(pathForView(currentView))}`;
}

function confirmLeaveAlertsIfDirty(): boolean {
  if (currentView !== "alerts" || !alertsControllerInstance?.hasUnsavedChanges()) {
    return true;
  }
  return window.confirm(
    tr(
      "告警与通知页面存在未保存的配置更改，确定放弃更改并离开吗？",
      "You have unsaved changes on the Alerts page. Discard changes and leave?",
    ),
  );
}

function navigateToView(view: ActiveView, opts: { replace?: boolean; skipDirtyCheck?: boolean } = {}): void {
  if (!opts.skipDirtyCheck && view !== currentView && !confirmLeaveAlertsIfDirty()) {
    return;
  }
  setPrivateMenuOpenState(false);
  setAccountMenuOpenState(false);
  if (currentView === "alerts" && view !== "alerts") {
    alertsControllerInstance?.stopPolling();
  }
  if (currentView === "autocast" && view !== "autocast") {
    stopAutoCastLiveStream();
  }
  if (currentView !== view) statusLoader.cancel();
  viewRenderSeq += 1;
  currentView = view;
  const targetPath = pathForView(view);
  if (window.location.pathname !== targetPath || window.location.hash) {
    if (opts.replace) window.history.replaceState({ view }, "", targetPath);
    else window.history.pushState({ view }, "", targetPath);
  }
  syncChromeForView();
  if (view === "alerts") {
    if (currentData?.authenticated && currentData.isAdmin !== false) {
      const seq = viewRenderSeq;
      renderChunkLoadingPlaceholder(tr("正在加载告警与通知控制台…", "Loading Alerts Console…"), 3);
      void getAlertsController()
        .then((ctrl) => {
          if (seq !== viewRenderSeq || currentView !== "alerts") return;
          return ctrl.load();
        })
        .catch(() => {
          if (seq === viewRenderSeq && currentView === "alerts") {
            renderChunkLoadError(tr("告警与通知模块加载失败", "Failed to load Alerts Console module"));
          }
        });
    } else if (currentData) {
      renderDashboard(currentData);
    } else {
      void loadStatus();
    }
    return;
  }
  if (isSharedSpaceView(view) && currentData?.authenticated) {
    const slug = view.slice(6);
    if (!sharedSpaceViews.has(slug)) {
      renderChunkLoadingPlaceholder(tr("正在加载共享状态大屏…", "Loading shared space…"), 4);
      void loadStatus();
      return;
    }
  }
  if ((view === "home-infra" || view === "fleet") && currentData?.authenticated && !currentData.homeInfra) {
    renderChunkLoadingPlaceholder(
      view === "fleet"
        ? tr("正在加载全舰队主机负载…", "Loading fleet host monitor…")
        : tr("正在加载私人监控空间…", "Loading private space…"),
      4,
    );
    void loadStatus();
    return;
  }
  if (view === "autocast" && currentData?.authenticated && !currentData.autoCast) {
    renderChunkLoadingPlaceholder(tr("正在加载内容矩阵产线…", "Loading content matrix…"), 4);
    void loadStatus();
    return;
  }
  if (currentData) renderDashboard(currentData);
  else void loadStatus();
}

function updateFooterSyncDisplay(): void {
  if (!currentData) return;
  const sync = fmtRelativeSync(currentData.generatedAt);
  footerUpdated.textContent = tr(`${sync.relative}（${sync.exact}）`, `${sync.relative} (${sync.exact})`);
  footerUpdated.classList.toggle("is-stale", sync.isStale);
  if (footerPulseDot) {
    footerPulseDot.classList.toggle("is-live", !sync.isStale);
    footerPulseDot.classList.toggle("is-stale", sync.isStale);
  }
}

async function runManualProbeRefresh(triggerBtn?: HTMLButtonElement | null): Promise<void> {
  if (triggerBtn) {
    triggerBtn.disabled = true;
    triggerBtn.textContent = tr("探测中…", "Probing…");
  }
  try {
    const resp = await fetch("/api/admin/refresh", { method: "POST" });
    if (!resp.ok) {
      const errBody = (await resp.json().catch(() => null)) as { message?: string } | null;
      dashboardNotice = errBody?.message || `${tr("手动探测失败", "Manual probe failed")} (${resp.status})`;
      if (currentData) renderDashboard(currentData, { preserveWindowScroll: true });
      return;
    }
    dashboardNotice = "";
    statusLoader.cancel();
    statusLoader.invalidateEtags();
    await loadStatus({ preserveWindowScroll: true, forceFresh: true });
  } finally {
    if (triggerBtn) {
      triggerBtn.disabled = false;
      triggerBtn.textContent = tr("立即探测", "Probe Now");
    }
  }
}

async function runSignOut(): Promise<void> {
  if (!confirmLeaveAlertsIfDirty()) return;
  setAccountMenuOpenState(false);
  statusLoader.cancel();
  const result = await fetch("/auth/logout", { method: "POST", signal: AbortSignal.timeout(15_000) }).catch(
    () => null,
  );
  if (!result?.ok) {
    window.alert(tr("未能确认退出，请重试。", "Could not confirm sign-out. Please retry."));
    return;
  }
  statusLoader.cancel();
  statusLoader.invalidateEtags();
  lastLiveFloorEtag = null;
  alertsControllerInstance?.reset();
  currentData = null;
  dashboardNotice = "";
  sharedSpaceViews.clear();
  sharedSpaceErrors.clear();
  sharedSpaceStates.clear();
  appRoot.replaceChildren();
  authControls.replaceChildren();
  navigateToView("status", { replace: true, skipDirtyCheck: true });
}

function renderAuthControls(data: StatusResponse): void {
  const loginHref = loginHrefForCurrentView(data.auth.loginUrl);

  if (!data.authenticated || !data.user) {
    privateMenuOpen = false;
    accountMenuOpen = false;
    if (topbarNav) {
      topbarNav.hidden = true;
      topbarNav.innerHTML = "";
    }
    authControls.innerHTML = `<a class="btn btn-ghost" href="${esc(loginHref)}" title="${esc(tr("共享与私人空间登录", "Shared & Private Space Sign-In"))}">${NAV_LOCK_ICON_SVG}<span>${esc(tr("空间登录", "Sign In"))}</span></a>`;
    if (footerAuthSlot) {
      footerAuthSlot.innerHTML = ` · <a class="footer-link" href="${esc(loginHref)}">${esc(tr("空间与运维登录", "Spaces & Admin"))}</a>`;
    }
    return;
  }

  if (footerAuthSlot) {
    footerAuthSlot.innerHTML = "";
  }

  const isAdmin = data.isAdmin !== false;

  if (topbarNav) {
    topbarNav.hidden = false;
    topbarNav.innerHTML = buildTopbarNavHtml(data, currentView, { privateMenuOpen });

    const menuToggle = topbarNav.querySelector<HTMLButtonElement>("[data-private-menu-toggle]");
    menuToggle?.addEventListener("click", (e) => {
      e.stopPropagation();
      setPrivateMenuOpenState(!privateMenuOpen);
    });

    topbarNav.querySelectorAll<HTMLAnchorElement>("[data-nav-view]").forEach((link) => {
      link.addEventListener("click", (e) => {
        if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
        e.preventDefault();
        const targetView = link.dataset.navView as ActiveView;
        setPrivateMenuOpenState(false);
        if (targetView !== currentView) navigateToView(targetView);
      });
    });
  }

  const email = data.user.email;
  const shortHandle = (data.user.name || email.split("@")[0] || email).trim();
  const avatarChar = (shortHandle[0] || "U").toUpperCase();
  const roleDesc = isAdmin
    ? tr("公共大屏运维管理员", "Public Ops Administrator")
    : tr("多租户空间成员", "Space Member");

  authControls.innerHTML = `
    ${
      isAdmin
        ? `<button type="button" id="refresh-now-btn" class="btn probe-btn-desktop" title="${esc(tr("立即触发全量服务探活与账单采集", "Trigger immediate probe & billing refresh"))}">${esc(tr("立即探测", "Probe Now"))}</button>`
        : ""
    }
    <div class="account-dropdown ${accountMenuOpen ? "is-open" : ""}" data-account-dropdown>
      <button type="button" class="account-trigger" data-account-menu-toggle aria-haspopup="menu" aria-expanded="${accountMenuOpen ? "true" : "false"}" title="${esc(`${email} · ${roleDesc}`)}">
        <span class="account-avatar" aria-hidden="true">${esc(avatarChar)}</span>
        <span class="account-short-label">${esc(shortHandle)}</span>
        <svg class="nav-chevron" width="12" height="12" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m4 6 4 4 4-4"/></svg>
      </button>
      <div class="account-menu" role="menu" ${accountMenuOpen ? "" : "hidden"}>
        <div class="account-menu-meta">
          <span class="account-menu-email">${esc(email)}</span>
          <span class="account-menu-role">${esc(roleDesc)}</span>
        </div>
        ${
          isAdmin
            ? `<button type="button" id="refresh-now-mobile-btn" class="account-menu-btn account-probe-mobile-only" role="menuitem"><span>${esc(tr("立即触发全量探测", "Probe All Services Now"))}</span></button>`
            : ""
        }
        <button type="button" id="logout-btn" class="account-menu-btn account-menu-btn-danger" role="menuitem">
          <span>${esc(tr("退出当前账号", "Sign Out"))}</span>
        </button>
      </div>
    </div>
  `;

  authControls.querySelector<HTMLButtonElement>("[data-account-menu-toggle]")?.addEventListener("click", (e) => {
    e.stopPropagation();
    setAccountMenuOpenState(!accountMenuOpen);
  });

  document.getElementById("refresh-now-btn")?.addEventListener("click", (ev) => {
    void runManualProbeRefresh(ev.currentTarget as HTMLButtonElement);
  });
  document.getElementById("refresh-now-mobile-btn")?.addEventListener("click", (ev) => {
    setAccountMenuOpenState(false);
    void runManualProbeRefresh(ev.currentTarget as HTMLButtonElement);
  });
  document.getElementById("logout-btn")?.addEventListener("click", () => {
    void runSignOut();
  });

  if (privateMenuOpen || accountMenuOpen) {
    clampAllOpenTopbarPopovers();
  }
}

function parseCloudTargetsText(targetsText: string): Array<{ name?: string; url: string }> {
  return targetsText
    .split(/\r?\n/)
    .map((ln) => ln.trim())
    .filter((ln) => ln && !ln.startsWith("#"))
    .map((ln) => {
      const eqIdx = ln.indexOf("=");
      if (eqIdx > 0 && !ln.slice(0, eqIdx).includes("://")) {
        return { name: ln.slice(0, eqIdx).trim(), url: ln.slice(eqIdx + 1).trim() };
      }
      return { url: ln };
    });
}

function deriveSlugSuggestion(inputName: string): string {
  const cleaned = inputName
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 38)
    .replace(/-+$/g, "");
  return cleaned.length >= 3 ? cleaned : "";
}

function renderNewSharedSpaceView(data: StatusResponse): void {
  const baseTitle = pickLocale(INSTANCE_CONFIG.brand.siteTitle, INSTANCE_CONFIG.brand.siteTitleEn);
  document.title = `${tr("上架多人共享大屏", "Create Shared Space")} · ${baseTitle}`;
  if (!data.authenticated) {
    appRoot.innerHTML = `
      <section class="section-card space-create-card">
        <h2>${esc(tr("上架多人共享状态大屏", "Create Shared Status Space"))}</h2>
        <p class="banner-sub" style="margin:0 0 14px">${esc(tr("请先使用管理员账号登录后创建多人共享大屏。", "Sign in with an administrator account to create a shared status space."))}</p>
        <a class="btn btn-primary" href="${esc(loginHrefForCurrentView(data.auth.loginUrl))}">${esc(tr(`使用 ${data.auth.providerName} 登录`, `Sign in with ${data.auth.providerName}`))}</a>
      </section>
    `;
    return;
  }
  if (!data.canCreateSharedSpace) {
    appRoot.innerHTML = `
      <section class="section-card space-create-card">
        <h2>${esc(tr("无权创建新的多人共享大屏", "Insufficient Permissions to Create Shared Space"))}</h2>
        <p class="banner-sub" style="margin:0 0 14px">${esc(tr("当前实例仅允许平台运维管理员上架新的多人共享大屏；上架后可委派任意课题组成员担任空间管理员。", "Only platform administrators can create new shared spaces; once created, any team member can be delegated as space admin."))}</p>
        <button type="button" id="back-from-new-space-btn" class="btn">${esc(tr("返回状态首页", "Back to Status"))}</button>
      </section>
    `;
    document.getElementById("back-from-new-space-btn")?.addEventListener("click", () => navigateToView("status"));
    return;
  }

  appRoot.innerHTML = `
    <section class="section-card space-create-card">
      <div class="space-create-head">
        <h2>${esc(tr("上架多人共享状态大屏", "Create Multi-Member Shared Space"))}</h2>
        <p class="region-subtitle">${esc(tr("将「谁能只读查看」与「谁能管理凭证和成员」清晰拆开（例如：所有内部成员可查看课题组算力负载，指定 1–2 位协管员负责维护探针 Token 与告警）。", "Separate read-only viewers from space administrators (e.g., all lab members can view GPU/compute utilization while 1–2 operators manage probe tokens and alerts)."))}</p>
      </div>
      ${newSpaceFormNotice ? `<div class="notice-bar notice-bar-warn" style="margin-bottom:12px">${esc(newSpaceFormNotice)}</div>` : ""}
      <form id="create-shared-space-form" class="space-create-form">
        <div class="space-form-grid">
          <label class="space-field">
            <span>${esc(tr("大屏名称 *", "Space Name *"))}</span>
            <input type="text" id="new-space-name" class="space-input" required placeholder="${esc(tr("例如：课题组计算资源", "e.g., Lab Compute Cluster"))}" />
          </label>
          <label class="space-field">
            <span>${esc(tr("路径标识 Slug *（英文小写与连字符）", "URL Slug * (lowercase letters, digits, hyphens)"))}</span>
            <input type="text" id="new-space-slug" class="space-input mono" required pattern="[a-z0-9][a-z0-9-]{1,36}[a-z0-9]" placeholder="${esc(tr("例如：lab-compute", "e.g., lab-compute"))}" />
          </label>
        </div>
        <div class="slug-preview-pill">
          <span>${esc(tr("大屏访问路径预览：", "Space URL Preview:"))}</span>
          <code id="new-space-slug-preview">/spaces/lab-compute</code>
        </div>
        <label class="space-field">
          <span>${esc(tr("副标题说明（可选）", "Subtitle / Description (Optional)"))}</span>
          <input type="text" id="new-space-desc" class="space-input" placeholder="${esc(tr("例如：实验室 4090 / Mac Studio 算力工作站与共享数据集 NAS 实时状态", "e.g., Live GPU, CPU, and shared storage telemetry across lab workstations"))}" />
        </label>
        <div class="space-form-grid">
          <label class="space-field">
            <span>${esc(tr("默认只读查看范围（Viewer Scope）", "Default Read-Only Viewer Scope"))}</span>
            <select id="new-space-visibility" class="space-select">
              <option value="internal_members" selected>${esc(tr("全部内部成员自动可查看（推荐 · 外部商业客户不可见）", "All internal members (Recommended · hidden from external guests)"))}</option>
              <option value="members_only">${esc(tr("仅下方显式名单内成员可查看", "Explicitly listed members only"))}</option>
              <option value="all_authenticated">${esc(tr("全部已登录用户均可只读查看", "All authenticated users (read-only)"))}</option>
            </select>
          </label>
          <label class="space-field">
            <span>${esc(tr("额外自动放行查看的邮箱域名（可选）", "Additional Allowed Viewer Domains (Optional)"))}</span>
            <input type="text" id="new-space-domains" class="space-input mono" placeholder="${esc(tr("逗号分隔，如 lab.example.org", "Comma-separated, e.g., lab.example.org"))}" />
          </label>
        </div>
        <div class="space-form-grid">
          <label class="space-field">
            <span>${esc(tr("指定空间管理员（Admin · 可管理探针与成员，你本人默认在内）", "Space Admins (can manage tokens & members; you are included)"))}</span>
            <input type="text" id="new-space-admins" class="space-input" placeholder="${esc(tr("可选填入 1–2 位协管员邮箱，逗号分隔", "Optional co-admin emails, comma-separated"))}" />
          </label>
          <label class="space-field">
            <span>${esc(tr("补充指定查看成员（Viewer · 如用个人邮箱的组内同学）", "Additional Viewers (e.g., personal email addresses)"))}</span>
            <input type="text" id="new-space-viewers" class="space-input" placeholder="${esc(tr("可选粘贴成员个人邮箱，逗号分隔", "Optional viewer emails, comma-separated"))}" />
          </label>
        </div>
        <label class="check-field" style="font-size:0.8rem">
          <input type="checkbox" id="new-space-hide-ip" checked />
          ${esc(tr("对普通只读查看成员隐藏节点内网 IP（若课题组成员需直接看机器内网 IP 连 SSH，可取消勾选）", "Redact private LAN IPs for read-only viewers (uncheck if members need LAN IPs for SSH)"))}
        </label>
        <div class="space-form-actions">
          <button type="submit" id="submit-new-space-btn" class="btn btn-primary">${esc(tr("创建并进入大屏", "Create & Open Space"))}</button>
          <button type="button" id="cancel-new-space-btn" class="btn">${esc(tr("取消", "Cancel"))}</button>
        </div>
      </form>
    </section>
  `;

  const nameInput = document.getElementById("new-space-name") as HTMLInputElement | null;
  const slugInput = document.getElementById("new-space-slug") as HTMLInputElement | null;
  const slugPreview = document.getElementById("new-space-slug-preview");
  let slugManuallyEdited = false;

  const updateSlugPreview = () => {
    const val = slugInput?.value.trim().toLowerCase() || "lab-compute";
    if (slugPreview) slugPreview.textContent = `/spaces/${val}`;
  };

  slugInput?.addEventListener("input", () => {
    slugManuallyEdited = Boolean(slugInput.value.trim());
    updateSlugPreview();
  });

  nameInput?.addEventListener("input", () => {
    if (!slugManuallyEdited && slugInput) {
      const suggested = deriveSlugSuggestion(nameInput.value);
      if (suggested) {
        slugInput.value = suggested;
        updateSlugPreview();
      }
    }
  });

  document.getElementById("cancel-new-space-btn")?.addEventListener("click", () => {
    newSpaceFormNotice = "";
    navigateToView("home-infra");
  });

  document.getElementById("create-shared-space-form")?.addEventListener("submit", async (e) => {
    e.preventDefault();
    const submitBtn = document.getElementById("submit-new-space-btn") as HTMLButtonElement;
    const name = (document.getElementById("new-space-name") as HTMLInputElement).value.trim();
    const slug = (document.getElementById("new-space-slug") as HTMLInputElement).value.trim().toLowerCase();
    const description = (document.getElementById("new-space-desc") as HTMLInputElement).value.trim();
    const visibilityMode =
      (document.getElementById("new-space-visibility") as unknown as { value: string }).value;
    const viewerDomains = (document.getElementById("new-space-domains") as HTMLInputElement).value.trim();
    const adminEmails = (document.getElementById("new-space-admins") as HTMLInputElement).value.trim();
    const viewerEmails = (document.getElementById("new-space-viewers") as HTMLInputElement).value.trim();
    const hideIpForViewers = (document.getElementById("new-space-hide-ip") as HTMLInputElement).checked;

    submitBtn.disabled = true;
    submitBtn.textContent = tr("创建中…", "Creating…");
    try {
      const resp = await fetch("/api/spaces", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          slug,
          name,
          description,
          visibilityMode,
          viewerDomains,
          hideIpForViewers,
          adminEmails,
          viewerEmails,
        }),
      });
      const res = (await resp.json().catch(() => null)) as {
        ok?: boolean;
        message?: string;
        spaceView?: HomeInfraView;
        sharedSpaces?: SharedSpaceSummaryItem[];
      } | null;
      if (!resp.ok || !res?.spaceView) {
        newSpaceFormNotice = res?.message || `${tr("创建失败", "Creation failed")} (HTTP ${resp.status})`;
        renderNewSharedSpaceView(data);
        return;
      }
      newSpaceFormNotice = "";
      statusLoader.invalidateEtags();
      const createdSlug = res.spaceView.sharedSpace?.slug ?? slug;
      sharedSpaceViews.set(createdSlug, res.spaceView);
      const st = makeFreshInfraPageState();
      st.showTenantAccess = true;
      st.notice = tr(
        `已创建共享大屏「${name}」。你可以签发课题组算力探针令牌，或点击「一键预览算力集群示例」体验效果。`,
        `Created shared space "${name}". Issue a probe token below or load a sample cluster preview.`,
      );
      sharedSpaceStates.set(createdSlug, st);
      if (currentData && res.sharedSpaces) {
        currentData.sharedSpaces = res.sharedSpaces;
      }
      navigateToView(`space:${createdSlug}`);
    } finally {
      submitBtn.disabled = false;
      submitBtn.textContent = tr("创建并进入大屏", "Create & Open Space");
    }
  });
}

function renderSharedSpaceDedicatedView(data: StatusResponse, slug: string): void {
  const baseTitle = pickLocale(INSTANCE_CONFIG.brand.siteTitle, INSTANCE_CONFIG.brand.siteTitleEn);
  if (!data.authenticated) {
    document.title = `${tr("共享状态大屏 · 登录验证", "Shared Space · Sign In")} · ${baseTitle}`;
    appRoot.innerHTML = `
      <section class="section-card">
        <h2>${esc(tr("多人共享状态大屏（受控访问）", "Shared Status Space (Authenticated Access)"))}</h2>
        <p class="banner-sub" style="margin:0 0 14px">${esc(tr(`该大屏面向授权内部成员或指定协作者开放，请使用 ${data.auth.providerName} 验证身份后查看。`, `This space is open to authorized team members and collaborators. Sign in with ${data.auth.providerName} to continue.`))}</p>
        <div style="display:flex;gap:10px;flex-wrap:wrap">
          <a class="btn btn-primary" href="${esc(loginHrefForCurrentView(data.auth.loginUrl))}">${esc(tr(`使用 ${data.auth.providerName} 登录`, `Sign in with ${data.auth.providerName}`))}</a>
          <button type="button" id="gate-back-status-btn" class="btn">${esc(tr("返回公开服务状态", "Back to Public Status"))}</button>
        </div>
      </section>
    `;
    document.getElementById("gate-back-status-btn")?.addEventListener("click", () => navigateToView("status"));
    return;
  }

  const errInfo = sharedSpaceErrors.get(slug);
  if (errInfo) {
    document.title = `${tr("访问受限", "Access Restricted")} · ${baseTitle}`;
    appRoot.innerHTML = `
      <section class="section-card">
        <h2>${esc(errInfo.status === 404 ? tr("共享大屏不存在", "Shared Space Not Found") : tr("无权查看此共享大屏", "Access Denied"))}</h2>
        <p class="banner-sub" style="margin:0 0 14px">${esc(errInfo.message)}</p>
        <button type="button" id="gate-back-status-btn" class="btn btn-primary">${esc(tr("返回状态首页", "Back to Status"))}</button>
      </section>
    `;
    document.getElementById("gate-back-status-btn")?.addEventListener("click", () => navigateToView("status"));
    return;
  }

  const spaceView = sharedSpaceViews.get(slug);
  if (!spaceView) {
    renderChunkLoadingPlaceholder(`${tr("正在加载共享大屏", "Loading shared space")} /spaces/${slug} …`, 4);
    void loadStatus();
    return;
  }

  let st = sharedSpaceStates.get(slug);
  if (!st) {
    st = makeFreshInfraPageState();
    sharedSpaceStates.set(slug, st);
  }
  const state = st;
  const baseApi = `/api/spaces/${encodeURIComponent(slug)}`;
  document.title = `${spaceView.sharedSpace?.name ?? slug} · ${baseTitle}`;

  const applyUpdatedSpace = (res: { spaceView?: HomeInfraView; sharedSpaces?: SharedSpaceSummaryItem[] }) => {
    if (currentView === `space:${slug}`) statusLoader.cancel();
    statusLoader.invalidateEtags();
    if (res.spaceView) sharedSpaceViews.set(slug, res.spaceView);
    if (currentData && res.sharedSpaces) {
      currentData.sharedSpaces = res.sharedSpaces;
      renderAuthControls(currentData);
    }
    if (currentData && currentView === `space:${slug}`) {
      renderSharedSpaceDedicatedView(currentData, slug);
    }
  };

  const renderWithModule = (mod: HomeInfraModule): void => {
    mod.renderHomeInfraPage(
      appRoot,
      { generatedAt: data.generatedAt, homeInfra: spaceView },
      state,
      buildDateSeries,
      {
        onStateChange: () => {
          if (currentData && currentView === `space:${slug}`) {
            const prevY = window.scrollY;
            renderSharedSpaceDedicatedView(currentData, slug);
            window.scrollTo({ top: prevY });
          }
        },
        onCreateToken: async (label, scopes) => {
          const resp = await fetch(`${baseApi}/tokens`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ label, scopes }),
          });
          if (resp.ok) {
            const res = (await resp.json()) as { token?: string; spaceView?: HomeInfraView };
            state.newTokenPlaintext = res.token ?? null;
            state.showTenantAccess = true;
            state.notice = tr(
              "已签发直属该共享大屏的上报令牌，请妥善复制保存。",
              "Issued a probe token for this shared space. Copy and store it securely.",
            );
            applyUpdatedSpace(res);
          } else {
            state.notice = `${tr("签发令牌失败", "Failed to issue token")} (HTTP ${resp.status})`;
            applyUpdatedSpace({});
          }
        },
        onRevokeToken: async (tokenId) => {
          const resp = await fetch(`${baseApi}/tokens?id=${encodeURIComponent(tokenId)}`, { method: "DELETE" });
          if (resp.ok) {
            const res = (await resp.json()) as { spaceView?: HomeInfraView };
            state.newTokenPlaintext = null;
            state.notice = tr("已吊销该共享大屏上报令牌。", "Revoked shared space probe token.");
            applyUpdatedSpace(res);
          } else {
            state.notice = `${tr("吊销令牌失败", "Failed to revoke token")} (HTTP ${resp.status})`;
            applyUpdatedSpace({});
          }
        },
        onLoadDemoSnapshot: async () => {
          const resp = await fetch(`${baseApi}/demo-snapshot`, { method: "POST" });
          if (resp.ok) {
            const res = (await resp.json()) as {
              spaceView?: HomeInfraView;
              sharedSpaces?: SharedSpaceSummaryItem[];
            };
            state.showTenantAccess = true;
            state.notice = tr(
              "已生成算力集群示例预览（含 CPU / AI / 存储三大总池与用户级占用台账）；可随时清除或由真实探针上报覆盖。",
              "Loaded sample compute cluster preview (CPU / AI / Storage pools & per-user ledger); clear anytime or overwrite with live probes.",
            );
            applyUpdatedSpace(res);
          } else {
            state.notice = `${tr("生成示例失败", "Failed to load demo preview")} (HTTP ${resp.status})`;
            applyUpdatedSpace({});
          }
        },
        onClearDemoSnapshot: async () => {
          const resp = await fetch(`${baseApi}/demo-snapshot`, { method: "DELETE" });
          if (resp.ok) {
            const res = (await resp.json()) as {
              spaceView?: HomeInfraView;
              sharedSpaces?: SharedSpaceSummaryItem[];
            };
            state.notice = tr("已清除示例预览，当前大屏恢复为空白待接入状态。", "Cleared demo preview; space reset to awaiting probe onboarding.");
            applyUpdatedSpace(res);
          } else {
            state.notice = `${tr("清除示例失败", "Failed to clear demo preview")} (HTTP ${resp.status})`;
            applyUpdatedSpace({});
          }
        },
        onSaveCloudTargets: async (siteName, targetsText) => {
          const targets = parseCloudTargetsText(targetsText);
          const resp = await fetch(`${baseApi}/cloud-targets`, {
            method: "PUT",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ siteName, targets }),
          });
          if (resp.ok) {
            const res = (await resp.json()) as {
              spaceView?: HomeInfraView;
              sharedSpaces?: SharedSpaceSummaryItem[];
            };
            state.notice =
              targets.length > 0
                ? tr(
                    `已保存 ${targets.length} 项共享监控地址并完成首轮探活，云端每 5 分钟自动巡检。`,
                    `Saved ${targets.length} cloud-probed endpoints and completed initial check (probed every 5 minutes).`,
                  )
                : tr("已清空云端零探针监控列表。", "Cleared agentless cloud probe list.");
            applyUpdatedSpace(res);
          } else {
            const err = (await resp.json().catch(() => null)) as { message?: string } | null;
            state.notice = err?.message || `${tr("保存失败", "Save failed")} (HTTP ${resp.status})`;
            applyUpdatedSpace({});
          }
        },
        onSaveSharedSpaceSettings: async (patch) => {
          const resp = await fetch(baseApi, {
            method: "PUT",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(patch),
          });
          if (resp.ok) {
            const res = (await resp.json()) as {
              spaceView?: HomeInfraView;
              sharedSpaces?: SharedSpaceSummaryItem[];
            };
            state.notice = tr("已保存共享大屏可见范围与查看者脱敏策略。", "Saved shared space visibility and IP redaction settings.");
            applyUpdatedSpace(res);
          } else {
            const err = (await resp.json().catch(() => null)) as { message?: string } | null;
            state.notice = err?.message || `${tr("保存设置失败", "Failed to save settings")} (HTTP ${resp.status})`;
            applyUpdatedSpace({});
          }
        },
        onAddSharedSpaceMembers: async (emailsText, role) => {
          const resp = await fetch(`${baseApi}/members`, {
            method: "PUT",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ emails: emailsText, role }),
          });
          if (resp.ok) {
            const res = (await resp.json()) as { addedCount?: number; spaceView?: HomeInfraView };
            state.notice = tr(
              `已更新 ${res.addedCount ?? 1} 位成员权限（${role === "admin" ? "空间管理" : "只读查看"}）。`,
              `Updated ${res.addedCount ?? 1} member(s) (${role === "admin" ? "Admin" : "Viewer"}).`,
            );
            applyUpdatedSpace(res);
          } else {
            const err = (await resp.json().catch(() => null)) as { message?: string } | null;
            state.notice = err?.message || `${tr("更新成员失败", "Failed to update members")} (HTTP ${resp.status})`;
            applyUpdatedSpace({});
          }
        },
        onRemoveSharedSpaceMember: async (email) => {
          const resp = await fetch(`${baseApi}/members?email=${encodeURIComponent(email)}`, {
            method: "DELETE",
          });
          if (resp.ok) {
            const res = (await resp.json()) as { spaceView?: HomeInfraView };
            state.notice = tr(`已移除成员 ${email}。`, `Removed member ${email}.`);
            applyUpdatedSpace(res);
          } else {
            const err = (await resp.json().catch(() => null)) as { message?: string } | null;
            state.notice = err?.message || `${tr("移除成员失败", "Failed to remove member")} (HTTP ${resp.status})`;
            applyUpdatedSpace({});
          }
        },
        onRemoveCollectorHost: async (collectorHost) => {
          const resp = await fetch(`${baseApi}/collectors?host=${encodeURIComponent(collectorHost)}`, {
            method: "DELETE",
          });
          if (resp.ok) {
            const res = (await resp.json()) as {
              spaceView?: HomeInfraView;
              sharedSpaces?: SharedSpaceSummaryItem[];
            };
            state.notice = tr(`已从共享大屏移除离线算力节点 ${collectorHost}。`, `Removed offline node ${collectorHost} from shared space.`);
            applyUpdatedSpace(res);
          } else {
            const err = (await resp.json().catch(() => null)) as { message?: string } | null;
            state.notice = err?.message || `${tr("移除节点失败", "Failed to remove node")} (HTTP ${resp.status})`;
            applyUpdatedSpace({});
          }
        },
        onDeleteSharedSpace: async () => {
          const resp = await fetch(baseApi, { method: "DELETE" });
          if (resp.ok) {
            const res = (await resp.json()) as { sharedSpaces?: SharedSpaceSummaryItem[] };
            statusLoader.invalidateEtags();
            sharedSpaceViews.delete(slug);
            sharedSpaceStates.delete(slug);
            if (currentData && res.sharedSpaces) {
              currentData.sharedSpaces = res.sharedSpaces;
            }
            navigateToView("status", { replace: true });
          } else {
            const err = (await resp.json().catch(() => null)) as { message?: string } | null;
            state.notice = err?.message || `${tr("删除共享大屏失败", "Failed to delete shared space")} (HTTP ${resp.status})`;
            applyUpdatedSpace({});
          }
        },
        onTestAlert: async (btn) => {
          btn.disabled = true;
          btn.textContent = tr("发送中…", "Sending…");
          try {
            const resp = await fetch(`${baseApi}/test-alert`, { method: "POST" });
            if (resp.ok) {
              const res = (await resp.json()) as {
                result?: { status?: string; detail?: string };
                recipients?: string[];
                deadman?: HomeInfraView["deadman"];
              };
              const cur = sharedSpaceViews.get(slug);
              if (cur && res.deadman) cur.deadman = res.deadman;
              const meta = deliveryStatusMeta(res.result?.status ?? "sent");
              const rcpt = (res.recipients ?? []).join(", ") || tr("空间管理员", "Space Admins");
              state.notice = tr(
                `共享大屏测试告警（收件管理员 ${rcpt}）· ${meta.label}`,
                `Shared space test alert (recipients: ${rcpt}) · ${meta.label}`,
              );
            } else {
              state.notice = `${tr("测试告警失败", "Test alert failed")} (HTTP ${resp.status})`;
            }
          } finally {
            applyUpdatedSpace({});
          }
        },
      },
    );
  };

  if (homeInfraModCached) {
    renderWithModule(homeInfraModCached);
    return;
  }
  const seq = viewRenderSeq;
  renderChunkLoadingPlaceholder(tr("正在加载共享大屏视图…", "Loading shared space view…"), 4);
  void loadHomeInfraMod()
    .then((mod) => {
      if (seq === viewRenderSeq && currentView === `space:${slug}` && sharedSpaceViews.has(slug)) {
        renderWithModule(mod);
      }
    })
    .catch(() => {
      if (seq === viewRenderSeq && currentView === `space:${slug}`) {
        renderChunkLoadError(tr("共享大屏模块加载失败", "Failed to load Shared Space module"));
      }
    });
}

function renderPersonalPrivateView(data: StatusResponse, mode: "home-infra" | "fleet"): void {
  const baseTitle = pickLocale(INSTANCE_CONFIG.brand.siteTitle, INSTANCE_CONFIG.brand.siteTitleEn);
  const isFleetMode = mode === "fleet";
  if (!data.authenticated) {
    document.title = `${isFleetMode ? tr("全舰队主机实时监控 · 登录验证", "Fleet Monitor · Sign In") : tr("我的私人监控空间 · 登录验证", "Private Space · Sign In")} · ${baseTitle}`;
    appRoot.innerHTML = `
      <section class="section-card">
        <h2>${esc(isFleetMode ? tr("全舰队主机实时监控（多租户加密隔离）", "Fleet Real-Time Host Monitor (Encrypted Multi-Tenant Isolation)") : tr("我的私人监控空间（多租户加密隔离）", "My Private Space (Encrypted Multi-Tenant Isolation)"))}</h2>
        <p class="banner-sub" style="margin:0 0 14px">${esc(tr("该视图按 OIDC 身份 sub 严格加密隔离，每位登录用户拥有自己独立的 AES-256-GCM 私人空间与自助上报令牌（查看与管理合一）。", "Isolated per OIDC subject with independent HKDF + AES-256-GCM encryption and self-service probe tokens."))}</p>
        <div style="display:flex;gap:10px;flex-wrap:wrap">
          <a class="btn btn-primary" href="${esc(loginHrefForCurrentView(data.auth.loginUrl))}">${esc(tr(`使用 ${data.auth.providerName} 登录`, `Sign in with ${data.auth.providerName}`))}</a>
          <button type="button" id="gate-back-status-btn" class="btn">${esc(tr("返回公开服务状态", "Back to Public Status"))}</button>
        </div>
      </section>
    `;
    document.getElementById("gate-back-status-btn")?.addEventListener("click", () => navigateToView("status"));
    return;
  }

  if (!data.homeInfra) {
    document.title = `${tr("私人空间未启用", "Private Space Disabled")} · ${baseTitle}`;
    appRoot.innerHTML = `
      <section class="section-card">
        <h2>${esc(tr("私人监控空间未启用", "Private Space Not Enabled"))}</h2>
        <p class="banner-sub" style="margin:0 0 14px">${esc(tr("当前实例未启用多租户私有拓扑扩展。", "Multi-tenant private topology extension is disabled on this instance."))}</p>
        <button type="button" id="gate-back-status-btn" class="btn btn-primary">${esc(tr("返回服务状态", "Back to Status"))}</button>
      </section>
    `;
    document.getElementById("gate-back-status-btn")?.addEventListener("click", () => navigateToView("status"));
    return;
  }

  document.title = isFleetMode
    ? `${tr("全舰队主机实时监控", "Fleet Real-Time Host Monitor")} · ${baseTitle}`
    : pickLocale(INSTANCE_CONFIG.brand.homeInfraTitle, INSTANCE_CONFIG.brand.homeInfraTitleEn);
  const homeInfraData = data.homeInfra;
  const rerenderActivePrivate = () => {
    if (currentData && (currentView === "home-infra" || currentView === "fleet")) {
      renderPersonalPrivateView(currentData, currentView);
    }
  };
  const renderWithModule = (mod: HomeInfraModule): void => {
    const callbacks = {
      onStateChange: () => {
        if (currentData && currentView === mode) {
          const prevY = window.scrollY;
          renderPersonalPrivateView(currentData, mode);
          window.scrollTo({ top: prevY });
        }
      },
      onNavigatePrivateView: (target: "fleet" | "home-infra") => navigateToView(target),
      onOpenCreateSharedSpace: data.canCreateSharedSpace ? () => navigateToView("new-space") : undefined,
      onCreateToken: async (label: string, scopes: string[]) => {
        const resp = await fetch("/api/tenant/tokens", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ label, scopes }),
        });
        if (resp.ok) {
          statusLoader.invalidateEtags();
          const res = (await resp.json()) as {
            ok: boolean;
            token?: string;
            space?: TenantSpaceView;
          };
          if (currentData?.homeInfra && res.space) {
            currentData.homeInfra.tenantSpace = res.space;
          }
          homeInfraState.newTokenPlaintext = res.token ?? null;
          homeInfraState.showTenantAccess = true;
          homeInfraState.notice = tr(
            "已成功签发私人空间上报令牌，请妥善复制保存。",
            "Issued private space probe token. Copy and store it securely.",
          );
        } else {
          homeInfraState.notice = `${tr("签发令牌失败", "Failed to issue token")} (HTTP ${resp.status})`;
        }
        rerenderActivePrivate();
      },
      onRevokeToken: async (tokenId: string) => {
        const resp = await fetch(`/api/tenant/tokens?id=${encodeURIComponent(tokenId)}`, {
          method: "DELETE",
        });
        if (resp.ok) {
          statusLoader.invalidateEtags();
          const res = (await resp.json()) as { space?: TenantSpaceView };
          if (currentData?.homeInfra && res.space) {
            currentData.homeInfra.tenantSpace = res.space;
          }
          homeInfraState.newTokenPlaintext = null;
          homeInfraState.notice = tr("已吊销该上报令牌。", "Revoked probe token.");
        } else {
          homeInfraState.notice = `${tr("吊销令牌失败", "Failed to revoke token")} (HTTP ${resp.status})`;
        }
        rerenderActivePrivate();
      },
      onLoadDemoSnapshot: async () => {
        const resp = await fetch("/api/tenant/demo-snapshot", { method: "POST" });
        if (resp.ok) {
          statusLoader.invalidateEtags();
          const res = (await resp.json()) as { homeInfra?: HomeInfraView };
          if (currentData && res.homeInfra) {
            currentData.homeInfra = res.homeInfra;
          }
          homeInfraState.showTenantAccess = true;
          homeInfraState.notice = tr(
            "已生成加密示例拓扑预览（仅你本人可见）；保存云端监控地址或接入内网探针后会自动覆盖。",
            "Generated encrypted sample topology preview (visible only to you); automatically overwritten once endpoints or probes report.",
          );
        } else {
          homeInfraState.notice = `${tr("生成示例拓扑失败", "Failed to load sample topology")} (HTTP ${resp.status})`;
        }
        rerenderActivePrivate();
      },
      onSaveCloudTargets: async (siteName: string, targetsText: string) => {
        const targets = parseCloudTargetsText(targetsText);
        const resp = await fetch("/api/tenant/cloud-targets", {
          method: "PUT",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ siteName, targets }),
        });
        if (resp.ok) {
          statusLoader.invalidateEtags();
          const res = (await resp.json()) as { homeInfra?: HomeInfraView };
          if (currentData && res.homeInfra) {
            currentData.homeInfra = res.homeInfra;
          }
          homeInfraState.notice =
            targets.length > 0
              ? tr(
                  `已保存 ${targets.length} 项私有监控地址并完成首轮探活，云端将每 5 分钟自动加密巡检。`,
                  `Saved ${targets.length} private endpoints and completed initial check (encrypted cloud probe every 5 minutes).`,
                )
              : tr("已清空云端零探针监控列表。", "Cleared agentless cloud probe list.");
        } else {
          const err = (await resp.json().catch(() => null)) as { message?: string } | null;
          homeInfraState.notice = err?.message || `${tr("保存失败", "Save failed")} (HTTP ${resp.status})`;
        }
        rerenderActivePrivate();
      },
      onTestAlert: async (btn: HTMLButtonElement) => {
        btn.disabled = true;
        btn.textContent = tr("发送中…", "Sending…");
        try {
          const resp = await fetch("/api/tenant/home-infra/test-alert", { method: "POST" });
          if (resp.ok) {
            statusLoader.invalidateEtags();
            const res = (await resp.json()) as {
              result?: { status?: string; detail?: string };
              deadman?: HomeInfraView["deadman"];
            };
            if (currentData?.homeInfra && res.deadman) {
              currentData.homeInfra.deadman = res.deadman;
            }
            const meta = deliveryStatusMeta(res.result?.status ?? "sent");
            const owner = currentData?.homeInfra?.ownerEmail ?? tr("所有者", "Owner");
            homeInfraState.notice = `${tr(`私人测试告警（收件人 ${owner}）`, `Private test alert (to ${owner})`)} · ${meta.label}${res.result?.detail ? `: ${res.result.detail}` : ""}`;
          } else {
            homeInfraState.notice = `${tr("私人测试告警请求失败", "Private test alert failed")} (HTTP ${resp.status})`;
          }
        } finally {
          rerenderActivePrivate();
        }
      },
    };
    if (isFleetMode) {
      mod.renderFleetMonitorPage(
        appRoot,
        { generatedAt: data.generatedAt, homeInfra: homeInfraData },
        homeInfraState,
        callbacks,
      );
    } else {
      mod.renderHomeInfraPage(
        appRoot,
        { generatedAt: data.generatedAt, homeInfra: homeInfraData },
        homeInfraState,
        buildDateSeries,
        callbacks,
      );
    }
  };

  if (homeInfraModCached) {
    renderWithModule(homeInfraModCached);
    return;
  }
  const seq = viewRenderSeq;
  renderChunkLoadingPlaceholder(
    isFleetMode
      ? tr("正在加载全舰队主机负载…", "Loading fleet host monitor…")
      : tr("正在加载私人监控空间…", "Loading private space…"),
    4,
  );
  void loadHomeInfraMod()
    .then((mod) => {
      if (seq === viewRenderSeq && currentView === mode && currentData?.homeInfra) {
        renderWithModule(mod);
      }
    })
    .catch(() => {
      if (seq === viewRenderSeq && currentView === mode) {
        renderChunkLoadError(
          isFleetMode
            ? tr("全舰队监控模块加载失败", "Failed to load Fleet Monitor module")
            : tr("私人监控空间模块加载失败", "Failed to load Private Space module"),
        );
      }
    });
}

function renderHomeInfraDedicatedView(data: StatusResponse): void {
  renderPersonalPrivateView(data, "home-infra");
}

function renderFleetDedicatedView(data: StatusResponse): void {
  renderPersonalPrivateView(data, "fleet");
}

function renderAutoCastDedicatedView(data: StatusResponse): void {
  const baseTitle = pickLocale(INSTANCE_CONFIG.brand.siteTitle, INSTANCE_CONFIG.brand.siteTitleEn);
  if (!data.authenticated) {
    document.title = `${tr("产线总控 · 登录验证", "Content Pipeline · Sign In")} · ${baseTitle}`;
    appRoot.innerHTML = `
      <section class="section-card">
        <h2>${esc(tr("内容矩阵与多主题产线总控（多租户加密空间）", "Content Matrix & Multi-Topic Pipeline (Encrypted Space)"))}</h2>
        <p class="banner-sub" style="margin:0 0 14px">${esc(tr(`该大屏严格隔离于公开状态页之外，仅限空间所有者账号通过 ${data.auth.providerName} 验证后查看生产漏斗与台账对账。`, `Isolated from public status views; sign in as the space owner via ${data.auth.providerName} to inspect pipeline funnels and ledger reconciliation.`))}</p>
        <div style="display:flex;gap:10px;flex-wrap:wrap">
          <a class="btn btn-primary" href="${esc(loginHrefForCurrentView(data.auth.loginUrl))}">${esc(tr(`使用 ${data.auth.providerName} 登录`, `Sign in with ${data.auth.providerName}`))}</a>
          <button type="button" id="gate-back-status-btn" class="btn">${esc(tr("返回公开服务状态", "Back to Public Status"))}</button>
        </div>
      </section>
    `;
    document.getElementById("gate-back-status-btn")?.addEventListener("click", () => navigateToView("status"));
    return;
  }

  if (!data.autoCast) {
    document.title = `${tr("产线总控未启用", "Pipeline Not Active")} · ${baseTitle}`;
    appRoot.innerHTML = `
      <section class="section-card">
        <h2>${esc(tr("当前空间暂无产线快照", "No Pipeline Snapshot in Current Space"))}</h2>
        <p class="banner-sub" style="margin:0 0 14px">${esc(tr("你可以在「我的私人空间」页面签发带 autocast 权限域的令牌以启用产线总控。", "Issue an ingest token with the autocast scope under My Private Space to enable pipeline telemetry."))}</p>
        <button type="button" id="gate-back-status-btn" class="btn btn-primary">${esc(tr("前往我的私人空间", "Open My Private Space"))}</button>
      </section>
    `;
    document.getElementById("gate-back-status-btn")?.addEventListener("click", () => navigateToView("home-infra"));
    return;
  }

  document.title =
    pickLocale(INSTANCE_CONFIG.autoCast?.pageTitle, INSTANCE_CONFIG.autoCast?.pageTitleEn) ||
    `${tr("产线总控", "Content Pipeline")} · ${baseTitle}`;
  ensureAutoCastLiveStream();
  const autoCastData = data.autoCast;
  const renderWithModule = (mod: AutoCastModule): void => {
    mod.renderAutoCastPage(
      appRoot,
      { generatedAt: data.generatedAt, autoCast: autoCastData },
      autoCastState,
      {
        onStateChange: () => {
          if (currentData && currentView === "autocast") {
            const prevY = window.scrollY;
            renderAutoCastDedicatedView(currentData);
            window.scrollTo({ top: prevY });
          }
        },
        onTestAlert: async (btn) => {
          btn.disabled = true;
          btn.textContent = tr("发送中…", "Sending…");
          try {
            const resp = await fetch("/api/tenant/autocast/test-alert", { method: "POST" });
            if (resp.ok) {
              statusLoader.invalidateEtags();
              const res = (await resp.json()) as {
                result?: { status?: string; detail?: string };
                deadman?: AutoCastView["deadman"];
              };
              if (currentData?.autoCast && res.deadman) {
                currentData.autoCast.deadman = res.deadman;
              }
              const meta = deliveryStatusMeta(res.result?.status ?? "sent");
              const owner = currentData?.autoCast?.ownerEmail ?? tr("所有者", "Owner");
              autoCastState.notice = `${tr(`产线测试告警（收件人 ${owner}）`, `Pipeline test alert (to ${owner})`)} · ${meta.label}${res.result?.detail ? `: ${res.result.detail}` : ""}`;
            } else {
              autoCastState.notice = `${tr("产线测试告警请求失败", "Pipeline test alert failed")} (HTTP ${resp.status})`;
            }
          } finally {
            if (currentData && currentView === "autocast") {
              renderAutoCastDedicatedView(currentData);
            }
          }
        },
      },
    );
  };

  if (autoCastModCached) {
    renderWithModule(autoCastModCached);
    return;
  }
  const seq = viewRenderSeq;
  renderChunkLoadingPlaceholder(tr("正在加载内容矩阵产线…", "Loading content matrix…"), 4);
  void loadAutoCastMod()
    .then((mod) => {
      if (seq === viewRenderSeq && currentView === "autocast" && currentData?.autoCast) {
        renderWithModule(mod);
      }
    })
    .catch(() => {
      if (seq === viewRenderSeq && currentView === "autocast") {
        renderChunkLoadError(tr("内容矩阵模块加载失败", "Failed to load Content Matrix module"));
      }
    });
}

function renderDashboard(data: StatusResponse, opts: { preserveWindowScroll?: boolean } = {}): void {
  viewRenderSeq += 1;
  const prevScrollY = opts.preserveWindowScroll ? window.scrollY : null;
  currentData = data;
  syncChromeForView();
  renderAuthControls(data);
  scheduleSignedInChunkPrefetch(data);
  const footerEngine = document.getElementById("footer-engine");
  if (footerEngine) {
    footerEngine.textContent =
      data.authenticated && data.isAdmin !== false
        ? pickLocale(
            INSTANCE_CONFIG.brand.footerEngine.adminText,
            INSTANCE_CONFIG.brand.footerEngine.adminTextEn,
          )
        : pickLocale(
            INSTANCE_CONFIG.brand.footerEngine.publicText,
            INSTANCE_CONFIG.brand.footerEngine.publicTextEn,
          );
  }
  updateFooterSyncDisplay();

  if (currentView === "new-space") {
    renderNewSharedSpaceView(data);
    if (prevScrollY !== null) window.scrollTo({ top: prevScrollY });
    return;
  }
  if (isSharedSpaceView(currentView)) {
    renderSharedSpaceDedicatedView(data, currentView.slice(6));
    if (prevScrollY !== null) window.scrollTo({ top: prevScrollY });
    return;
  }
  if (currentView === "fleet") {
    renderFleetDedicatedView(data);
    if (prevScrollY !== null) window.scrollTo({ top: prevScrollY });
    return;
  }
  if (currentView === "home-infra") {
    renderHomeInfraDedicatedView(data);
    if (prevScrollY !== null) window.scrollTo({ top: prevScrollY });
    return;
  }
  if (currentView === "autocast") {
    renderAutoCastDedicatedView(data);
    if (prevScrollY !== null) window.scrollTo({ top: prevScrollY });
    return;
  }
  if (currentView === "alerts") {
    if (!data.authenticated || data.isAdmin === false) {
      const baseTitle = pickLocale(INSTANCE_CONFIG.brand.siteTitle, INSTANCE_CONFIG.brand.siteTitleEn);
      document.title = `${tr("告警与通知 · 管理员权限", "Alerts · Admin Required")} · ${baseTitle}`;
      appRoot.innerHTML = `
        <section class="section-card">
          <h2>${esc(tr("公共云服务告警与通知中心", "Public Cloud Alerting & Notification Center"))}</h2>
          <p class="banner-sub" style="margin:0 0 14px">${esc(
            data.authenticated
              ? tr(
                  "当前账号为普通空间成员身份，仅团队公共大屏管理员可修改公共云服务告警策略。共享大屏与私人空间的死信告警在各自空间页面独立管理。",
                  "Signed in as a standard space member. Only public ops administrators can modify global cloud alert policies; manage space-level deadman alerts inside each space.",
                )
              : tr(
                  "请先使用运维管理员账号登录后配置通知通道与投递策略。",
                  "Sign in as an administrator to configure notification channels and delivery rules.",
                ),
          )}</p>
          <div style="display:flex;gap:10px;flex-wrap:wrap">
            ${!data.authenticated ? `<a class="btn btn-primary" href="${esc(loginHrefForCurrentView(data.auth.loginUrl))}">${esc(tr(`使用 ${data.auth.providerName} 登录`, `Sign in with ${data.auth.providerName}`))}</a>` : ""}
            <button type="button" id="gate-back-status-btn" class="btn">${esc(tr("返回服务状态", "Back to Status"))}</button>
          </div>
        </section>
      `;
      document.getElementById("gate-back-status-btn")?.addEventListener("click", () => navigateToView("status"));
      return;
    }
    const seq = viewRenderSeq;
    renderChunkLoadingPlaceholder(tr("正在加载告警与通知控制台…", "Loading Alerts Console…"), 3);
    void getAlertsController()
      .then((ctrl) => {
        if (seq !== viewRenderSeq || currentView !== "alerts") return;
        if (!ctrl.hasData()) {
          return ctrl.load();
        }
        ctrl.render();
      })
      .catch(() => {
        if (seq === viewRenderSeq && currentView === "alerts") {
          renderChunkLoadError(tr("告警与通知模块加载失败", "Failed to load Alerts Console module"));
        }
      });
    return;
  }

  const dashboardViewData: StatusResponse =
    data.authenticated && data.isAdmin === false
      ? { ...data, authenticated: false }
      : data;

  const seq = viewRenderSeq;
  renderStatusDashboardView(appRoot, dashboardViewData, {
    currentDays,
    expandedPanels,
    cloudTopoState,
    cloudTopologyMod: cloudTopoModCached,
    onRequestTopologyLoad: () => {
      void loadCloudTopologyMod()
        .then(() => {
          if (seq === viewRenderSeq && currentView === "status" && currentData) {
            renderDashboard(currentData, { preserveWindowScroll: true });
          }
        })
        .catch(() => {});
    },
    dashboardNotice,
    onDaysChange: (nextDays) => {
      userPinnedDays = true;
      if (nextDays === currentDays) return;
      currentDays = nextDays;
      void loadStatus({ preserveWindowScroll: true });
    },
    onNoticeChange: (next) => {
      dashboardNotice = next;
    },
    onRerender: () => {
      try {
        localStorage.setItem("opl_status_cloud_topo_collapsed_v1", cloudTopoState.collapsed ? "1" : "0");
      } catch {
        // Ignore storage errors
      }
      if (currentData) renderDashboard(currentData, { preserveWindowScroll: true });
    },
    onReloadStatus: () => {
      statusLoader.cancel();
      statusLoader.invalidateEtags();
      return loadStatus({ preserveWindowScroll: true, forceFresh: true });
    },
  });

  if (prevScrollY !== null) {
    window.scrollTo({ top: prevScrollY });
  }
}

function hydrateServiceBars(data: StatusResponse): StatusResponse {
  const days = data.windowDays === 30 ? 30 : 90;
  const dates = buildDateSeries(days, data.generatedAt || new Date().toISOString());
  return {
    ...data,
    services: data.services.map((svc) => {
      const byDay = new Map(svc.bars.map((b) => [b.dayUtc, b]));
      return {
        ...svc,
        bars: dates.map(
          (d) =>
            byDay.get(d) ?? {
              dayUtc: d,
              totalChecks: 0,
              okChecks: 0,
              degradedChecks: 0,
              failChecks: 0,
              avgLatencyMs: 0,
              maxLatencyMs: 0,
              state: "unknown" as const,
              uptimePct: null,
            },
        ),
      };
    }),
  };
}

function loadStatus(opts: { preserveWindowScroll?: boolean; forceFresh?: boolean } = {}): Promise<void> {
  return statusLoader.load(
    currentView,
    currentDays,
    (data, space) => {
      if (!data.authenticated) {
        sharedSpaceViews.clear();
        sharedSpaceErrors.clear();
        sharedSpaceStates.clear();
      }
      if (space && "view" in space) {
        sharedSpaceErrors.delete(space.slug);
        sharedSpaceViews.set(space.slug, space.view);
      } else if (space) {
        sharedSpaceViews.delete(space.slug);
        sharedSpaceErrors.set(space.slug, {
          status: space.status,
          message:
            space.message ||
            (space.status === 404
              ? tr("未找到该多人共享大屏。", "Shared space not found.")
              : tr("当前账号无权查看此多人共享大屏。", "Your account does not have access to this shared space.")),
        });
      }
      lastStatusFetchAt = Date.now();
      let effectiveData = data;
      if (!userPinnedDays && currentDays === 90 && data.windowDays === 90 && data.services.length > 0) {
        const maxMonitoredDays = data.services.reduce(
          (max, svc) => Math.max(max, svc.bars.filter((b) => b.totalChecks > 0).length),
          0,
        );
        if (maxMonitoredDays > 0 && maxMonitoredDays <= 30) {
          currentDays = 30;
          effectiveData = { ...data, windowDays: 30 };
        }
      }
      renderDashboard(hydrateServiceBars(effectiveData), opts);
    },
    (status) => {
      appRoot.innerHTML = `<section class="banner banner-outage"><div class="banner-left"><span class="status-dot-wrap status-dot-wrap-outage"><span class="status-dot status-outage"></span></span><div><h1>${esc(tr("服务状态读取失败", "Failed to Load Service Status"))}${status ? ` (HTTP ${status})` : ""}</h1><p class="banner-sub">${esc(tr("网络异常或边缘网关繁忙，请稍后刷新页面重试", "Network error or edge gateway busy; please refresh shortly"))}</p></div></div></section>`;
    },
    {
      forceFresh: opts.forceFresh,
      onNotModified: () => {
        lastStatusFetchAt = Date.now();
        updateFooterSyncDisplay();
      },
    },
  );
}

syncInitialSkeletonCopy();
initOplLangToggle(langToggle, () => {
  syncInitialSkeletonCopy();
  if (currentData) renderDashboard(currentData, { preserveWindowScroll: true });
});

function resolveCurrentThemeFor3d(): "light" | "dark" {
  const attr = document.documentElement.getAttribute("data-theme");
  if (attr === "dark" || attr === "light") return attr;
  return window.matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light";
}

function isActiveAutoCastPluginIframe(): boolean {
  const mode = autoCastState.viewMode ?? "overview";
  return resolveAutoCastViewPlugin(mode).kind === "iframe";
}

function postToWorkshop3dIframe(message: Record<string, unknown>): void {
  const iframe = appRoot.querySelector<HTMLIFrameElement>(".ac-3d-iframe");
  if (!iframe?.contentWindow) return;
  try {
    iframe.contentWindow.postMessage(message, window.location.origin);
  } catch {
    // Ignore cross-context postMessage errors
  }
}

function syncAllStateToWorkshop3d(): void {
  const theme = resolveCurrentThemeFor3d();
  const snap = currentData?.autoCast?.liveFloor?.v3Snapshot ?? null;
  postToWorkshop3dIframe({
    protocol: "opl-autocast-view/v1",
    source: "opl-autocast-host",
    type: "opl-autocast-sync",
    viewId: autoCastState.viewMode ?? "overview",
    visible: currentView === "autocast" && isActiveAutoCastPluginIframe(),
    theme,
    snapshot: snap,
  });
  postToWorkshop3dIframe({ type: "opl-3d-theme", theme });
  if (snap) {
    postToWorkshop3dIframe({ type: "opl-3d-snapshot", snapshot: snap });
  }
}

if (typeof window !== "undefined") {
  window.addEventListener("message", (ev: MessageEvent) => {
    if (ev.origin !== window.location.origin) return;
    const msg = ev.data as { type?: string } | null;
    if (msg?.type === "opl-3d-ready" || msg?.type === "opl-autocast-view-ready") {
      syncAllStateToWorkshop3d();
    }
  });
}

initThemeToggle(themeToggle);
if (typeof MutationObserver !== "undefined") {
  const themeObserver = new MutationObserver(() => {
    if (currentView === "autocast" && isActiveAutoCastPluginIframe()) {
      syncAllStateToWorkshop3d();
    }
  });
  themeObserver.observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme"] });
}
if (typeof window !== "undefined" && typeof window.matchMedia === "function") {
  window.matchMedia("(prefers-color-scheme: dark)").addEventListener("change", () => {
    if (currentView === "autocast" && isActiveAutoCastPluginIframe()) {
      syncAllStateToWorkshop3d();
    }
  });
}
if (INSTANCE_CONFIG.brand.enableOplSwitcher && CAPABILITIES_CONFIG.extensions.suiteSwitcher.enabled) {
  initOplAppSwitcher(document, {
    current: CAPABILITIES_CONFIG.extensions.suiteSwitcher.currentAppId as Parameters<
      typeof initOplAppSwitcher
    >[1] extends infer P
      ? P extends { current?: infer C }
        ? C
        : never
      : never,
    rootDomain: CAPABILITIES_CONFIG.extensions.suiteSwitcher.rootDomain,
  });
} else {
  document.querySelector<HTMLElement>("[data-opl-switcher]")?.setAttribute("hidden", "");
}
const brandParentEl = document.querySelector<HTMLElement>(".opl-brand-parent");
if (brandParentEl) brandParentEl.textContent = INSTANCE_CONFIG.brand.parentName;
const brandProductEl = document.querySelector<HTMLElement>(".opl-brand-product");
if (brandProductEl) brandProductEl.textContent = INSTANCE_CONFIG.brand.productName;
initTooltipController(tooltipEl, () => currentData);
syncChromeForView();

brandHomeLink?.addEventListener("click", (e) => {
  if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
  if (currentData?.authenticated || currentView !== "status") {
    e.preventDefault();
    navigateToView("status");
  }
});

document.addEventListener("click", (e) => {
  if (privateMenuOpen) {
    const wrap = topbarNav?.querySelector<HTMLElement>("[data-private-nav-dropdown]");
    if (wrap && e.target instanceof Node && !wrap.contains(e.target)) {
      setPrivateMenuOpenState(false);
    }
  }
  if (accountMenuOpen) {
    const wrap = authControls.querySelector<HTMLElement>("[data-account-dropdown]");
    if (wrap && e.target instanceof Node && !wrap.contains(e.target)) {
      setAccountMenuOpenState(false);
    }
  }
  if (e.target instanceof Element && e.target.closest(".opl-switcher__btn")) {
    requestAnimationFrame(() => clampAllOpenTopbarPopovers());
  }
});

window.addEventListener("resize", () => {
  clampAllOpenTopbarPopovers();
});

document.addEventListener("keydown", (e) => {
  if (e.key === "Escape") {
    if (privateMenuOpen) setPrivateMenuOpenState(false);
    if (accountMenuOpen) setAccountMenuOpenState(false);
  }
});

window.addEventListener("beforeunload", (e) => {
  if (currentView === "alerts" && alertsControllerInstance?.hasUnsavedChanges()) {
    e.preventDefault();
    e.returnValue = "";
  }
});

window.addEventListener("popstate", () => {
  const next = parseViewFromLocation();
  if (currentView === "alerts" && next !== "alerts" && !confirmLeaveAlertsIfDirty()) {
    window.history.pushState({ view: "alerts" }, "", pathForView("alerts"));
    return;
  }
  if (currentView === "alerts" && next !== "alerts") alertsControllerInstance?.stopPolling();
  if (currentView !== next) statusLoader.cancel();
  viewRenderSeq += 1;
  currentView = next;
  syncChromeForView();
  if ((next === "home-infra" || next === "fleet") && currentData?.authenticated && !currentData.homeInfra) {
    renderChunkLoadingPlaceholder(
      next === "fleet"
        ? tr("正在加载全舰队主机负载…", "Loading fleet host monitor…")
        : tr("正在加载私人监控空间…", "Loading private space…"),
      4,
    );
    void loadStatus();
    return;
  }
  if (next === "autocast" && currentData?.authenticated && !currentData.autoCast) {
    renderChunkLoadingPlaceholder(tr("正在加载内容矩阵产线…", "Loading content matrix…"), 4);
    void loadStatus();
    return;
  }
  if (isSharedSpaceView(next) && currentData?.authenticated && !sharedSpaceViews.has(next.slice(6))) {
    renderChunkLoadingPlaceholder(tr("正在加载共享状态大屏…", "Loading shared space…"), 4);
    void loadStatus();
    return;
  }
  if (currentData) renderDashboard(currentData);
  else void loadStatus();
});

let autoCastLiveEs: EventSource | null = null;
let autoCastCloudPulseTimer: ReturnType<typeof setInterval> | null = null;
let autoCastClockTickTimer: ReturnType<typeof setInterval> | null = null;
let localSseRetryAfterMs = 0;
let cloudPulseInFlight = false;
let lastLiveFloorEtag: string | null = null;
let sharedAlertAudioCtx: AudioContext | null = null;

function fmtTickStopwatch(sec: number): string {
  const total = Math.max(0, Math.floor(sec));
  const hrs = Math.floor(total / 3600);
  const mins = Math.floor((total % 3600) / 60);
  const rem = total % 60;
  const mm = String(mins).padStart(2, "0");
  const ss = String(rem).padStart(2, "0");
  return hrs > 0 ? `${hrs}:${mm}:${ss}` : `${mm}:${ss}`;
}

function fmtTickAgo(sec: number): string {
  const s = Math.max(0, Math.floor(sec));
  if (s < 5) return tr("刚刚", "just now");
  if (s < 60) return tr(`${s} 秒前`, `${s}s ago`);
  if (s < 3600) {
    const m = Math.floor(s / 60);
    const r = s % 60;
    return r > 0 ? tr(`${m} 分 ${r} 秒前`, `${m}m ${r}s ago`) : tr(`${m} 分钟前`, `${m}m ago`);
  }
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  return m > 0 ? tr(`${h} 小时 ${m} 分前`, `${h}h ${m}m ago`) : tr(`${h} 小时前`, `${h}h ago`);
}

function fmtTickCountdown(targetIso: string, nowMs: number): string {
  const targetMs = Date.parse(targetIso);
  if (!Number.isFinite(targetMs)) return "--:--:--";
  const diffSec = Math.max(0, Math.floor((targetMs - nowMs) / 1000));
  if (diffSec === 0) return tr("正在开闸连发中", "Publishing window open");
  const h = Math.floor(diffSec / 3600);
  const m = Math.floor((diffSec % 3600) / 60);
  const s = diffSec % 60;
  return `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
}

function tickAutoCastLiveClocks(): void {
  if (currentView !== "autocast" || document.hidden || autoCastState.viewMode !== "factory") return;
  const nowMs = Date.now();
  appRoot.querySelectorAll<HTMLElement>("[data-live-elapsed-since]").forEach((el) => {
    const iso = el.dataset.liveElapsedSince;
    if (!iso) return;
    const t = Date.parse(iso);
    if (Number.isFinite(t)) {
      el.textContent = fmtTickStopwatch((nowMs - t) / 1000);
    }
  });
  appRoot.querySelectorAll<HTMLElement>("[data-live-ago-since]").forEach((el) => {
    const iso = el.dataset.liveAgoSince;
    if (!iso) return;
    const t = Date.parse(iso);
    if (Number.isFinite(t)) {
      el.textContent = fmtTickAgo((nowMs - t) / 1000);
    }
  });
  appRoot.querySelectorAll<HTMLElement>("[data-live-countdown-to]").forEach((el) => {
    const iso = el.dataset.liveCountdownTo;
    if (!iso) return;
    el.textContent = fmtTickCountdown(iso, nowMs);
  });
}

const seenAutoCastAlertIds = new Set<string>();
let seenAlertsSeeded = false;

function playAutoCastAlertChime(isWarn: boolean): void {
  try {
    const AudioCtx =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtx) return;
    if (!sharedAlertAudioCtx || sharedAlertAudioCtx.state === "closed") {
      sharedAlertAudioCtx = new AudioCtx();
    }
    if (sharedAlertAudioCtx.state === "suspended") {
      void sharedAlertAudioCtx.resume().catch(() => {});
    }
    const ctx = sharedAlertAudioCtx;
    const now = ctx.currentTime;
    const freqs = isWarn ? [440, 349.23] : [587.33, 880];
    freqs.forEach((freq, idx) => {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = "sine";
      osc.frequency.setValueAtTime(freq, now + idx * 0.13);
      gain.gain.setValueAtTime(0.0001, now + idx * 0.13);
      gain.gain.exponentialRampToValueAtTime(0.08, now + idx * 0.13 + 0.02);
      gain.gain.exponentialRampToValueAtTime(0.0001, now + idx * 0.13 + 0.22);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(now + idx * 0.13);
      osc.stop(now + idx * 0.13 + 0.24);
    });
  } catch {
    // Ignore autoplay restrictions
  }
}

function notifyAutoCastLiveAlerts(incoming: AutoCastLiveFloorPayload): void {
  const list = incoming.alerts ?? [];
  const activeFenceAlertIds = new Set(
    list.map((a) => a.id).filter((id) => typeof id === "string" && id.startsWith("v3_version_fence_lagging:")),
  );
  for (const prevId of [...seenAutoCastAlertIds]) {
    if (prevId.startsWith("v3_version_fence_lagging:") && !activeFenceAlertIds.has(prevId)) {
      seenAutoCastAlertIds.delete(prevId);
    }
  }
  if (!seenAlertsSeeded) {
    list.forEach((a) => seenAutoCastAlertIds.add(a.id));
    seenAlertsSeeded = true;
    return;
  }
  for (const a of list) {
    if (seenAutoCastAlertIds.has(a.id)) continue;
    seenAutoCastAlertIds.add(a.id);
    if (!autoCastState.liveAlertsEnabled) continue;
    if (a.level === "critical" || a.level === "warn" || a.level === "milestone") {
      playAutoCastAlertChime(a.level !== "milestone");
      try {
        if ("Notification" in window && Notification.permission === "granted") {
          const title = tr(a.title, a.titleEn || a.title);
          const body = tr(a.detail, a.detailEn || a.detail);
          new Notification(title, { body });
        }
      } catch {
        // Ignore Notification errors
      }
    }
  }
}

if (typeof window !== "undefined") {
  window.addEventListener("opl-autocast-test-chime", () => {
    playAutoCastAlertChime(false);
    try {
      if ("Notification" in window && Notification.permission === "granted") {
        new Notification(tr("实时制作与发布提醒已就绪", "Live Production & Publish Alerts Ready"), {
          body: tr(
            "当批次 100% 完工或发布工作站出现异常弹窗时将第一时间通知你。",
            "You will be notified immediately when a batch finishes or a publish workstation needs attention.",
          ),
        });
      }
    } catch {
      // Ignore Notification errors
    }
  });
}

function applyIncomingLiveFloor(
  incoming: AutoCastLiveFloorPayload | AutoCastStoredLiveFloorSnapshot,
  transport: "local_sse" | "cloud_pulse",
  syncSec?: number | null,
): void {
  if (!currentData?.autoCast || !incoming?.collectedAt) return;
  const prevIso = currentData.autoCast.liveFloor?.collectedAt;
  const prevTs = prevIso ? Date.parse(prevIso) : NaN;
  const nextTs = Date.parse(incoming.collectedAt);
  if (Number.isFinite(prevTs) && Number.isFinite(nextTs) && nextTs < prevTs) {
    return;
  }
  const changed = prevIso !== incoming.collectedAt || autoCastState.liveTransport !== transport;
  currentData.autoCast.liveFloor = {
    ...incoming,
    receivedAt: "receivedAt" in incoming && incoming.receivedAt ? incoming.receivedAt : new Date().toISOString(),
  };
  currentData.autoCast.liveFloorSyncSeconds = typeof syncSec === "number" ? syncSec : 0;
  autoCastState.liveTransport = transport;
  notifyAutoCastLiveAlerts(incoming);
  if (!changed || currentView !== "autocast" || document.hidden) return;
  const activeTag = document.activeElement?.tagName ?? "";
  if (activeTag === "INPUT" || activeTag === "TEXTAREA") return;
  if (isActiveAutoCastPluginIframe()) {
    const snap =
      "v3Snapshot" in incoming && incoming.v3Snapshot
        ? incoming.v3Snapshot
        : currentData.autoCast.liveFloor?.v3Snapshot;
    if (snap) {
      postToWorkshop3dIframe({
        protocol: "opl-autocast-view/v1",
        source: "opl-autocast-host",
        type: "opl-autocast-sync",
        viewId: autoCastState.viewMode ?? "overview",
        visible: true,
        theme: resolveCurrentThemeFor3d(),
        snapshot: snap,
      });
      postToWorkshop3dIframe({ type: "opl-3d-snapshot", snapshot: snap });
    }
    return;
  }
  if (autoCastState.viewMode === "factory") {
    if (typeof document !== "undefined" && document.documentElement.classList.contains("ac-lf-dragging-active")) {
      return;
    }
    const prevY = window.scrollY;
    renderAutoCastDedicatedView(currentData);
    window.scrollTo({ top: prevY });
  }
}

async function pollAutoCastCloudLiveFloor(): Promise<void> {
  if (cloudPulseInFlight || currentView !== "autocast" || document.hidden || autoCastLiveEs) return;
  if (!currentData?.authenticated || !currentData.autoCast) return;
  cloudPulseInFlight = true;
  try {
    const headers: Record<string, string> = {};
    if (lastLiveFloorEtag) {
      headers["If-None-Match"] = lastLiveFloorEtag;
    }
    const resp = await fetch("/api/tenant/autocast/live-floor", {
      cache: "no-store",
      ...(lastLiveFloorEtag ? { headers } : {}),
    });
    if (resp.status === 304) return;
    if (!resp.ok) return;
    const etag = resp.headers.get("ETag");
    if (etag) {
      lastLiveFloorEtag = etag;
    }
    const doc = (await resp.json().catch(() => null)) as {
      ok?: boolean;
      liveFloor?: AutoCastStoredLiveFloorSnapshot | null;
      liveFloorSyncSeconds?: number | null;
    } | null;
    if (doc?.ok && doc.liveFloor) {
      applyIncomingLiveFloor(doc.liveFloor, "cloud_pulse", doc.liveFloorSyncSeconds ?? null);
    }
  } catch {
    // Ignore transient network errors; next 5s pulse will retry
  } finally {
    cloudPulseInFlight = false;
  }
}

function tryConnectLocalFactorySse(): void {
  if (autoCastLiveEs || typeof EventSource !== "function" || Date.now() < localSseRetryAfterMs) return;
  if (!currentData?.autoCast) return;
  const ssePort = currentData.autoCast.liveFloor?.localSsePort || 18926;
  const loopHost = ["127", "0", "0", "1"].join(".");
  const endpoint = ["ht" + "tp", `//${loopHost}:${ssePort}/events`].join(":");
  try {
    const es = new EventSource(endpoint);
    autoCastLiveEs = es;
    const handleEvent = (ev: MessageEvent) => {
      try {
        const parsed = JSON.parse(String(ev.data || "{}")) as AutoCastLiveFloorPayload;
        if (parsed && parsed.guardian && parsed.workloads) {
          applyIncomingLiveFloor(parsed, "local_sse", 0);
        }
      } catch {
        // Ignore malformed SSE frames
      }
    };
    es.addEventListener("live-floor", handleEvent as EventListener);
    es.onmessage = handleEvent;
    es.onerror = () => {
      es.close();
      if (autoCastLiveEs === es) autoCastLiveEs = null;
      localSseRetryAfterMs = Date.now() + 25_000;
      if (currentData?.autoCast?.liveFloor && autoCastState.liveTransport === "local_sse") {
        autoCastState.liveTransport = "cloud_pulse";
      }
      void pollAutoCastCloudLiveFloor();
    };
  } catch {
    localSseRetryAfterMs = Date.now() + 25_000;
  }
}

function ensureAutoCastLiveStream(): void {
  if (currentView !== "autocast" || !currentData?.authenticated || !currentData.autoCast) return;
  if (currentData.autoCast.liveFloor && autoCastState.liveTransport === "snapshot") {
    autoCastState.liveTransport = "cloud_pulse";
  }
  tryConnectLocalFactorySse();
  if (!autoCastCloudPulseTimer) {
    autoCastCloudPulseTimer = setInterval(() => {
      if (currentView !== "autocast") {
        stopAutoCastLiveStream();
        return;
      }
      if (!autoCastLiveEs && Date.now() >= localSseRetryAfterMs) {
        tryConnectLocalFactorySse();
      }
      if (!autoCastLiveEs) {
        void pollAutoCastCloudLiveFloor();
      }
    }, 5_000);
  }
  if (!autoCastClockTickTimer) {
    autoCastClockTickTimer = setInterval(tickAutoCastLiveClocks, 1_000);
  }
}

function stopAutoCastLiveStream(): void {
  if (autoCastLiveEs) {
    autoCastLiveEs.close();
    autoCastLiveEs = null;
  }
  if (autoCastCloudPulseTimer) {
    clearInterval(autoCastCloudPulseTimer);
    autoCastCloudPulseTimer = null;
  }
  if (autoCastClockTickTimer) {
    clearInterval(autoCastClockTickTimer);
    autoCastClockTickTimer = null;
  }
}

void loadStatus();
setInterval(() => {
  updateFooterSyncDisplay();
  const activeTag = document.activeElement?.tagName ?? "";
  const isEditingForm = activeTag === "INPUT" || activeTag === "TEXTAREA" || activeTag === "SELECT";
  if (
    !document.hidden &&
    !isEditingForm &&
    (currentView === "fleet" ||
      currentView === "home-infra" ||
      isSharedSpaceView(currentView) ||
      (currentView === "autocast" && currentData?.autoCast?.publish?.runner.state === "running"))
  ) {
    void loadStatus({ preserveWindowScroll: true });
  }
}, 30_000);
setInterval(() => {
  const activeTag = document.activeElement?.tagName ?? "";
  const isEditingForm = activeTag === "INPUT" || activeTag === "TEXTAREA" || activeTag === "SELECT";
  if (
    (currentView === "status" ||
      currentView === "fleet" ||
      currentView === "home-infra" ||
      currentView === "autocast" ||
      isSharedSpaceView(currentView)) &&
    !document.hidden &&
    !isEditingForm
  ) {
    void loadStatus({ preserveWindowScroll: true });
  }
}, 180_000);
document.addEventListener("visibilitychange", () => {
  if (!document.hidden) {
    updateFooterSyncDisplay();
    if (
      (currentView === "status" ||
        currentView === "fleet" ||
        currentView === "home-infra" ||
        currentView === "autocast" ||
        isSharedSpaceView(currentView)) &&
      Date.now() - lastStatusFetchAt >= 60_000
    ) {
      void loadStatus({ preserveWindowScroll: true });
    }
  }
});
