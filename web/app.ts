import { CAPABILITIES_CONFIG } from "../config/capabilities.config.ts";
import { INSTANCE_CONFIG } from "../config/instance.config.ts";
import type { AutoCastView, HomeInfraView, TenantSpaceView } from "../src/types.ts";
import { initOplAppSwitcher } from "./brand-kit/opl-switcher.ts";
import { renderHomeInfraPage, type HomeInfraPageState } from "./home-infra.ts";
import { buildDateSeries, deliveryStatusMeta, esc, fmtRelativeSync } from "./shared/format.ts";
import { getUiLocale, toggleUiLocale, tr } from "./shared/i18n.ts";
import { initThemeToggle } from "./shared/theme.ts";
import { initTooltipController } from "./shared/tooltip.ts";
import type { ActiveView, StatusResponse } from "./shared/types.ts";
import { createAlertsController } from "./views/alerts-config.ts";
import { renderAutoCastPage, type AutoCastPageState } from "./views/autocast.ts";
import type { CloudTopologyState } from "./views/cloud-topology.ts";
import { renderStatusDashboardView } from "./views/status-dashboard.ts";

function parseViewFromLocation(): ActiveView {
  const path = window.location.pathname.replace(/\/+$/, "") || "/";
  const hash = window.location.hash;
  if (path === "/home-infra" || hash === "#home-infra") return "home-infra";
  if (path === "/autocast" || hash === "#autocast") return "autocast";
  if (path === "/alerts" || hash === "#alerts") return "alerts";
  return "status";
}

function pathForView(view: ActiveView): string {
  if (view === "home-infra") return "/home-infra";
  if (view === "autocast") return "/autocast";
  if (view === "alerts") return "/alerts";
  return "/";
}

let currentDays: 30 | 90 = 90;
let currentView: ActiveView = parseViewFromLocation();
let currentData: StatusResponse | null = null;
let dashboardNotice = "";
let lastStatusFetchAt = 0;

const expandedPanels = new Set<string>();
const cloudTopoState: CloudTopologyState = {
  selectedNodeId: null,
  zoom: "fit",
  collapsed: false,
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

const homeInfraState: HomeInfraPageState = {
  activeTab: "home",
  tabOrder: readSavedTabOrder(),
  tabReorderMode: false,
  selectedNodeId: null,
  expandedGroups: new Set<string>(),
  layoutMode: "auto",
  inspectorOpen: false,
  fullscreen: false,
  zoom: "fit",
  domainFilter: "all",
  showFriendDevices: false,
  showTenantAccess: false,
  newTokenPlaintext: null,
  notice: "",
};

const autoCastState: AutoCastPageState = {
  filter: "delivered",
  search: "",
  selectedEpisodeKey: null,
  showPendingQueues: false,
  notice: "",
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

const LOCK_ICON_SVG = `<svg class="nav-lock" width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="11" width="18" height="11" rx="2" /><path d="M7 11V7a5 5 0 0 1 10 0v4" /></svg>`;

const alertsController = createAlertsController({
  appRoot,
  getCurrentData: () => currentData,
  getCurrentView: () => currentView,
  renderAuthControls,
  navigateToView: (view) => navigateToView(view),
});

function syncChromeForView(): void {
  const isWide = currentView === "status" || currentView === "home-infra" || currentView === "autocast";
  pageShell?.classList.toggle("page-shell-wide", isWide);
  document.body.classList.toggle("is-wide-view", isWide);
}

function loginHrefForCurrentView(baseLoginUrl: string): string {
  if (currentView === "status") return baseLoginUrl;
  const sep = baseLoginUrl.includes("?") ? "&" : "?";
  return `${baseLoginUrl}${sep}return_to=${encodeURIComponent(pathForView(currentView))}`;
}

function confirmLeaveAlertsIfDirty(): boolean {
  if (currentView !== "alerts" || !alertsController.hasUnsavedChanges()) {
    return true;
  }
  return window.confirm("告警与通知页面存在未保存的配置更改，确定放弃更改并离开吗？");
}

function navigateToView(view: ActiveView, opts: { replace?: boolean; skipDirtyCheck?: boolean } = {}): void {
  if (!opts.skipDirtyCheck && view !== currentView && !confirmLeaveAlertsIfDirty()) {
    return;
  }
  if (currentView === "alerts" && view !== "alerts") {
    alertsController.stopPolling();
  }
  currentView = view;
  const targetPath = pathForView(view);
  if (window.location.pathname !== targetPath || window.location.hash) {
    if (opts.replace) window.history.replaceState({ view }, "", targetPath);
    else window.history.pushState({ view }, "", targetPath);
  }
  syncChromeForView();
  if (view === "alerts") {
    if (currentData?.authenticated && currentData.isAdmin !== false) {
      void alertsController.load();
    } else if (currentData) {
      renderDashboard(currentData);
    }
    return;
  }
  if (view === "autocast" && currentData?.authenticated && !currentData.autoCast) {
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

function renderAuthControls(data: StatusResponse): void {
  const loginHref = loginHrefForCurrentView(data.auth.loginUrl);

  if (!data.authenticated || !data.user) {
    if (topbarNav) {
      topbarNav.hidden = true;
      topbarNav.innerHTML = "";
    }
    authControls.innerHTML = `<a class="btn btn-ghost" href="${esc(loginHref)}" title="${esc(tr("私有空间与运维登录", "Private Space & Ops Sign-In"))}">${LOCK_ICON_SVG}<span>${esc(tr("空间登录", "Sign In"))}</span></a>`;
    if (footerAuthSlot) {
      footerAuthSlot.innerHTML = ` · <a class="footer-link" href="${esc(loginHref)}">${esc(tr("私有空间与运维登录", "Private Space & Admin"))}</a>`;
    }
    return;
  }

  if (footerAuthSlot) {
    footerAuthSlot.innerHTML = "";
  }

  const isAdmin = data.isAdmin !== false;

  if (topbarNav) {
    const navLinks: Array<{ view: ActiveView; href: string; label: string; dotState?: string; isPrivate?: boolean }> = [
      {
        view: "status",
        href: "/",
        label: isAdmin ? tr("云端服务与成本", "Services & Cost") : tr("公开服务可用性", "Public Status"),
        dotState: data.overallState,
      },
    ];
    if (data.autoCast) {
      const acLabel =
        data.autoCast.funnel.liveTotalEpisodes > 0
          ? `${tr("科普视频产线", "Pipeline")} (${data.autoCast.funnel.liveTotalEpisodes}/${data.autoCast.funnel.sealedEpisodes || data.autoCast.funnel.liveTotalEpisodes})`
          : tr("科普视频产线", "Content Pipeline");
      navLinks.push({
        view: "autocast",
        href: "/autocast",
        label: acLabel,
        dotState: data.autoCast.overallState,
        isPrivate: true,
      });
    }
    if (data.homeInfra) {
      navLinks.push({
        view: "home-infra",
        href: "/home-infra",
        label: tr("多站点与私有设施", "Private Topology"),
        dotState: data.homeInfra.overallState,
        isPrivate: true,
      });
    }
    if (isAdmin) {
      navLinks.push({ view: "alerts", href: "/alerts", label: tr("告警与通知", "Alerts") });
    }

    topbarNav.hidden = false;
    topbarNav.innerHTML = navLinks
      .map(
        (item) =>
          `<a class="nav-link" href="${esc(item.href)}" data-nav-view="${esc(item.view)}" ${currentView === item.view ? 'aria-current="page"' : ""}>${item.dotState ? `<span class="nav-dot status-${esc(item.dotState)}"></span>` : ""}${item.isPrivate ? LOCK_ICON_SVG : ""}<span>${esc(item.label)}</span></a>`,
      )
      .join("");

    topbarNav.querySelectorAll<HTMLAnchorElement>("[data-nav-view]").forEach((link) => {
      link.addEventListener("click", (e) => {
        if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
        e.preventDefault();
        const targetView = link.dataset.navView as ActiveView;
        if (targetView !== currentView) navigateToView(targetView);
      });
    });
  }

  authControls.innerHTML = `
    <span class="user-pill" title="${esc(isAdmin ? tr("当前已登录管理员账号", "Signed-in administrator") : tr("当前已登录租户私有空间", "Signed-in private space tenant"))}">${esc(data.user.email)}</span>
    ${
      isAdmin
        ? `<button type="button" id="refresh-now-btn" class="btn" title="${esc(tr("立即触发全量服务探活与账单采集", "Trigger immediate probe & billing refresh"))}">${esc(tr("立即探测", "Probe Now"))}</button>`
        : ""
    }
    <button type="button" id="logout-btn" class="btn btn-ghost">${esc(tr("退出", "Sign Out"))}</button>
  `;

  document.getElementById("refresh-now-btn")?.addEventListener("click", async (ev) => {
    const btn = ev.currentTarget as HTMLButtonElement;
    btn.disabled = true;
    btn.textContent = tr("探测中…", "Probing…");
    try {
      const resp = await fetch("/api/admin/refresh", { method: "POST" });
      if (!resp.ok) {
        const errBody = (await resp.json().catch(() => null)) as { message?: string } | null;
        dashboardNotice = errBody?.message || `${tr("手动探测失败", "Manual probe failed")} (${resp.status})`;
        if (currentData) renderDashboard(currentData, { preserveWindowScroll: true });
        return;
      }
      dashboardNotice = "";
      await loadStatus({ preserveWindowScroll: true });
    } finally {
      btn.disabled = false;
      btn.textContent = tr("立即探测", "Probe Now");
    }
  });

  document.getElementById("logout-btn")?.addEventListener("click", async () => {
    if (!confirmLeaveAlertsIfDirty()) return;
    alertsController.reset();
    await fetch("/auth/logout", { method: "POST" });
    navigateToView("status", { replace: true, skipDirtyCheck: true });
    void loadStatus();
  });
}

function renderHomeInfraDedicatedView(data: StatusResponse): void {
  if (!data.authenticated) {
    document.title = `私有网络拓扑 · 登录验证 · ${INSTANCE_CONFIG.brand.siteTitle}`;
    appRoot.innerHTML = `
      <section class="section-card">
        <h2>多站点与私有基础设施（多租户加密空间）</h2>
        <p class="banner-sub" style="margin:0 0 14px">该视图按 OIDC 身份 <code>sub</code> 严格加密隔离，每位登录用户拥有自己独立的 AES-256-GCM 私有空间与自助上报令牌。</p>
        <div style="display:flex;gap:10px;flex-wrap:wrap">
          <a class="btn btn-primary" href="${esc(loginHrefForCurrentView(data.auth.loginUrl))}">使用 ${esc(data.auth.providerName)} 登录</a>
          <button type="button" id="gate-back-status-btn" class="btn">返回公开服务状态</button>
        </div>
      </section>
    `;
    document.getElementById("gate-back-status-btn")?.addEventListener("click", () => navigateToView("status"));
    return;
  }

  if (!data.homeInfra) {
    document.title = `私有基础设施未启用 · ${INSTANCE_CONFIG.brand.siteTitle}`;
    appRoot.innerHTML = `
      <section class="section-card">
        <h2>私有基础设施空间未启用</h2>
        <p class="banner-sub" style="margin:0 0 14px">当前实例未启用多租户私有拓扑扩展。</p>
        <button type="button" id="gate-back-status-btn" class="btn btn-primary">返回服务状态</button>
      </section>
    `;
    document.getElementById("gate-back-status-btn")?.addEventListener("click", () => navigateToView("status"));
    return;
  }

  document.title = INSTANCE_CONFIG.brand.homeInfraTitle;
  renderHomeInfraPage(
    appRoot,
    { generatedAt: data.generatedAt, homeInfra: data.homeInfra },
    homeInfraState,
    buildDateSeries,
    {
      onStateChange: () => {
        if (currentData && currentView === "home-infra") {
          const prevY = window.scrollY;
          renderHomeInfraDedicatedView(currentData);
          window.scrollTo({ top: prevY });
        }
      },
      onCreateToken: async (label, scopes) => {
        const resp = await fetch("/api/tenant/tokens", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ label, scopes }),
        });
        if (resp.ok) {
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
          homeInfraState.notice = "已成功签发私有空间上报令牌，请妥善复制保存。";
        } else {
          homeInfraState.notice = `签发令牌失败 (HTTP ${resp.status})`;
        }
        if (currentData && currentView === "home-infra") {
          renderHomeInfraDedicatedView(currentData);
        }
      },
      onRevokeToken: async (tokenId) => {
        const resp = await fetch(`/api/tenant/tokens?id=${encodeURIComponent(tokenId)}`, {
          method: "DELETE",
        });
        if (resp.ok) {
          const res = (await resp.json()) as { space?: TenantSpaceView };
          if (currentData?.homeInfra && res.space) {
            currentData.homeInfra.tenantSpace = res.space;
          }
          homeInfraState.newTokenPlaintext = null;
          homeInfraState.notice = "已吊销该上报令牌。";
        } else {
          homeInfraState.notice = `吊销令牌失败 (HTTP ${resp.status})`;
        }
        if (currentData && currentView === "home-infra") {
          renderHomeInfraDedicatedView(currentData);
        }
      },
      onLoadDemoSnapshot: async () => {
        const resp = await fetch("/api/tenant/demo-snapshot", { method: "POST" });
        if (resp.ok) {
          const res = (await resp.json()) as { homeInfra?: HomeInfraView };
          if (currentData && res.homeInfra) {
            currentData.homeInfra = res.homeInfra;
          }
          homeInfraState.showTenantAccess = true;
          homeInfraState.notice = "已生成加密示例拓扑预览（仅你本人可见）；保存云端监控地址或接入内网探针后会自动覆盖。";
        } else {
          homeInfraState.notice = `生成示例拓扑失败 (HTTP ${resp.status})`;
        }
        if (currentData && currentView === "home-infra") {
          renderHomeInfraDedicatedView(currentData);
        }
      },
      onSaveCloudTargets: async (siteName, targetsText) => {
        const targets = targetsText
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
        const resp = await fetch("/api/tenant/cloud-targets", {
          method: "PUT",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ siteName, targets }),
        });
        if (resp.ok) {
          const res = (await resp.json()) as { homeInfra?: HomeInfraView };
          if (currentData && res.homeInfra) {
            currentData.homeInfra = res.homeInfra;
          }
          homeInfraState.notice =
            targets.length > 0
              ? `已保存 ${targets.length} 项私有监控地址并完成首轮探活，云端将每 5 分钟自动加密巡检。`
              : "已清空云端零探针监控列表。";
        } else {
          const err = (await resp.json().catch(() => null)) as { message?: string } | null;
          homeInfraState.notice = err?.message || `保存失败 (HTTP ${resp.status})`;
        }
        if (currentData && currentView === "home-infra") {
          renderHomeInfraDedicatedView(currentData);
        }
      },
      onTestAlert: async (btn) => {
        btn.disabled = true;
        btn.textContent = "发送中…";
        try {
          const resp = await fetch("/api/tenant/home-infra/test-alert", { method: "POST" });
          if (resp.ok) {
            const res = (await resp.json()) as {
              result?: { status?: string; detail?: string };
              deadman?: HomeInfraView["deadman"];
            };
            if (currentData?.homeInfra && res.deadman) {
              currentData.homeInfra.deadman = res.deadman;
            }
            const meta = deliveryStatusMeta(res.result?.status ?? "sent");
            homeInfraState.notice = `私人测试告警（收件人 ${currentData?.homeInfra?.ownerEmail ?? "所有者"}）· ${meta.label}${res.result?.detail ? `：${res.result.detail}` : ""}`;
          } else {
            homeInfraState.notice = `私人测试告警请求失败 (HTTP ${resp.status})`;
          }
        } finally {
          if (currentData && currentView === "home-infra") {
            renderHomeInfraDedicatedView(currentData);
          }
        }
      },
    },
  );
}

function renderAutoCastDedicatedView(data: StatusResponse): void {
  if (!data.authenticated) {
    document.title = `产线总控 · 登录验证 · ${INSTANCE_CONFIG.brand.siteTitle}`;
    appRoot.innerHTML = `
      <section class="section-card">
        <h2>科普视频产线与发布总控（多租户加密空间）</h2>
        <p class="banner-sub" style="margin:0 0 14px">该大屏严格隔离于公开状态页之外，仅限空间所有者账号通过 ${esc(data.auth.providerName)} 验证后查看生产漏斗与台账对账。</p>
        <div style="display:flex;gap:10px;flex-wrap:wrap">
          <a class="btn btn-primary" href="${esc(loginHrefForCurrentView(data.auth.loginUrl))}">使用 ${esc(data.auth.providerName)} 登录</a>
          <button type="button" id="gate-back-status-btn" class="btn">返回公开服务状态</button>
        </div>
      </section>
    `;
    document.getElementById("gate-back-status-btn")?.addEventListener("click", () => navigateToView("status"));
    return;
  }

  if (!data.autoCast) {
    document.title = `产线总控未启用 · ${INSTANCE_CONFIG.brand.siteTitle}`;
    appRoot.innerHTML = `
      <section class="section-card">
        <h2>当前空间暂无产线快照</h2>
        <p class="banner-sub" style="margin:0 0 14px">你可以在「多站点与私有设施」页面签发带 <code>autocast</code> 权限域的令牌以启用产线总控。</p>
        <button type="button" id="gate-back-status-btn" class="btn btn-primary">前往私有设施与凭证</button>
      </section>
    `;
    document.getElementById("gate-back-status-btn")?.addEventListener("click", () => navigateToView("home-infra"));
    return;
  }

  document.title = INSTANCE_CONFIG.autoCast?.pageTitle || `产线总控 · ${INSTANCE_CONFIG.brand.siteTitle}`;
  renderAutoCastPage(
    appRoot,
    { generatedAt: data.generatedAt, autoCast: data.autoCast },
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
        btn.textContent = "发送中…";
        try {
          const resp = await fetch("/api/tenant/autocast/test-alert", { method: "POST" });
          if (resp.ok) {
            const res = (await resp.json()) as {
              result?: { status?: string; detail?: string };
              deadman?: AutoCastView["deadman"];
            };
            if (currentData?.autoCast && res.deadman) {
              currentData.autoCast.deadman = res.deadman;
            }
            const meta = deliveryStatusMeta(res.result?.status ?? "sent");
            autoCastState.notice = `产线测试告警（收件人 ${currentData?.autoCast?.ownerEmail ?? "所有者"}）· ${meta.label}${res.result?.detail ? `：${res.result.detail}` : ""}`;
          } else {
            autoCastState.notice = `产线测试告警请求失败 (HTTP ${resp.status})`;
          }
        } finally {
          if (currentData && currentView === "autocast") {
            renderAutoCastDedicatedView(currentData);
          }
        }
      },
    },
  );
}

function renderDashboard(data: StatusResponse, opts: { preserveWindowScroll?: boolean } = {}): void {
  const prevScrollY = opts.preserveWindowScroll ? window.scrollY : null;
  currentData = data;
  syncChromeForView();
  renderAuthControls(data);
  const footerEngine = document.getElementById("footer-engine");
  if (footerEngine) {
    footerEngine.textContent =
      data.authenticated && data.isAdmin !== false
        ? INSTANCE_CONFIG.brand.footerEngine.adminText
        : INSTANCE_CONFIG.brand.footerEngine.publicText;
  }
  updateFooterSyncDisplay();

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
      document.title = `告警与通知 · 管理员权限 · ${INSTANCE_CONFIG.brand.siteTitle}`;
      appRoot.innerHTML = `
        <section class="section-card">
          <h2>公共云服务告警与通知中心</h2>
          <p class="banner-sub" style="margin:0 0 14px">${data.authenticated ? "当前账号为普通租户身份，仅团队运维管理员可修改公共云服务告警策略。私有空间死信告警可在「多站点与私有设施」独立测试与接收。" : "请先使用运维管理员账号登录后配置通知通道与投递策略。"}</p>
          <div style="display:flex;gap:10px;flex-wrap:wrap">
            ${!data.authenticated ? `<a class="btn btn-primary" href="${esc(loginHrefForCurrentView(data.auth.loginUrl))}">使用 ${esc(data.auth.providerName)} 登录</a>` : ""}
            <button type="button" id="gate-back-status-btn" class="btn">返回服务状态</button>
          </div>
        </section>
      `;
      document.getElementById("gate-back-status-btn")?.addEventListener("click", () => navigateToView("status"));
      return;
    }
    if (!alertsController.hasData()) {
      void alertsController.load();
    } else {
      alertsController.render();
    }
    return;
  }

  // Note: for non-admin authenticated tenants viewing `/`, `renderStatusDashboardView` checks `data.authenticated && data.hosts` / `data.billing`.
  // Passing `authenticated: Boolean(data.authenticated && data.isAdmin !== false)` to the public/admin status dashboard renderer ensures non-admin tenants see the clean public status view on `/` while keeping their topbar signed in!
  const dashboardViewData: StatusResponse =
    data.authenticated && data.isAdmin === false
      ? { ...data, authenticated: false }
      : data;

  renderStatusDashboardView(appRoot, dashboardViewData, {
    currentDays,
    expandedPanels,
    cloudTopoState,
    dashboardNotice,
    onDaysChange: (nextDays) => {
      currentDays = nextDays;
      void loadStatus({ preserveWindowScroll: true });
    },
    onNoticeChange: (next) => {
      dashboardNotice = next;
    },
    onRerender: () => {
      if (currentData) renderDashboard(currentData, { preserveWindowScroll: true });
    },
    onReloadStatus: () => loadStatus({ preserveWindowScroll: true }),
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

async function loadStatus(opts: { preserveWindowScroll?: boolean } = {}): Promise<void> {
  const viewQuery = currentView === "autocast" ? "&view=autocast" : "";
  const resp = await fetch(`/api/status?days=${currentDays}${viewQuery}`, { cache: "no-store" });
  if (!resp.ok) {
    appRoot.innerHTML = `<section class="banner banner-outage"><div class="banner-left"><span class="status-dot-wrap status-dot-wrap-outage"><span class="status-dot status-outage"></span></span><div><h1>服务状态读取失败 (HTTP ${resp.status})</h1><p class="banner-sub">网络异常或边缘网关繁忙，请稍后刷新页面重试</p></div></div></section>`;
    return;
  }
  lastStatusFetchAt = Date.now();
  const data = hydrateServiceBars((await resp.json()) as StatusResponse);
  renderDashboard(data, opts);
}

const langToggle = document.getElementById("lang-toggle") as HTMLButtonElement | null;
function syncLangToggleButton(): void {
  if (!langToggle) return;
  const locale = getUiLocale();
  document.documentElement.lang = locale;
  langToggle.textContent = locale === "en" ? "中文" : "EN";
}
syncLangToggleButton();
langToggle?.addEventListener("click", () => {
  toggleUiLocale();
  syncLangToggleButton();
  if (currentData) renderDashboard(currentData, { preserveWindowScroll: true });
});

initThemeToggle(themeToggle);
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

window.addEventListener("beforeunload", (e) => {
  if (currentView === "alerts" && alertsController.hasUnsavedChanges()) {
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
  if (currentView === "alerts" && next !== "alerts") alertsController.stopPolling();
  currentView = next;
  syncChromeForView();
  if (currentData) renderDashboard(currentData);
  else void loadStatus();
});

void loadStatus();
setInterval(() => {
  updateFooterSyncDisplay();
  if (
    currentView === "autocast" &&
    !document.hidden &&
    currentData?.autoCast?.publish?.runner.state === "running"
  ) {
    void loadStatus({ preserveWindowScroll: true });
  }
}, 30_000);
setInterval(() => {
  if ((currentView === "status" || currentView === "home-infra" || currentView === "autocast") && !document.hidden) {
    void loadStatus({ preserveWindowScroll: true });
  }
}, 180_000);
document.addEventListener("visibilitychange", () => {
  if (!document.hidden) {
    updateFooterSyncDisplay();
    if (
      (currentView === "status" || currentView === "home-infra" || currentView === "autocast") &&
      Date.now() - lastStatusFetchAt >= 60_000
    ) {
      void loadStatus({ preserveWindowScroll: true });
    }
  }
});
