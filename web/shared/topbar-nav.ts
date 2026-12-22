import type { HealthState } from "../../src/types.ts";
import { esc } from "./format.ts";
import { tr } from "./i18n.ts";
import type { ActiveView, StatusResponse } from "./types.ts";

export const NAV_LOCK_ICON_SVG = `<svg class="nav-lock" width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="11" width="18" height="11" rx="2" /><path d="M7 11V7a5 5 0 0 1 10 0v4" /></svg>`;
export const NAV_GROUP_ICON_SVG = `<svg class="nav-lock" width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M17 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2" /><circle cx="9" cy="7" r="4" /><path d="M23 21v-2a4 4 0 0 0-3-3.87" /><path d="M16 3.13a4 4 0 0 1 0 7.75" /></svg>`;
const NAV_CHEVRON_SVG = `<svg class="nav-chevron" width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="6 9 12 15 18 9" /></svg>`;
const NAV_CHECK_SVG = `<svg class="nav-menu-check" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="20 6 9 17 4 12" /></svg>`;
const NAV_PLUS_SVG = `<svg class="nav-plus" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><line x1="12" y1="5" x2="12" y2="19" /><line x1="5" y1="12" x2="19" y2="12" /></svg>`;

export interface PrivateSpaceMenuItem {
  view: ActiveView;
  href: string;
  label: string;
  shortLabel: string;
  subtitle: string;
  badge?: string;
  dotState: HealthState;
}

const STATE_SEVERITY: Record<HealthState, number> = {
  outage: 3,
  degraded: 2,
  operational: 1,
  unknown: 0,
};

export function aggregateWorstHealthState(states: readonly HealthState[]): HealthState {
  let best: HealthState = "unknown";
  let bestScore = -1;
  for (const st of states) {
    const sc = STATE_SEVERITY[st] ?? 0;
    if (sc > bestScore) {
      best = st;
      bestScore = sc;
    }
  }
  return best;
}

export function collectPrivateSpaceMenuItems(
  data: StatusResponse,
  currentView: ActiveView,
): PrivateSpaceMenuItem[] {
  const items: PrivateSpaceMenuItem[] = [];
  const homeSummary = data.privateSpacesSummary?.homeInfra;

  if (data.homeInfra || homeSummary) {
    const snap = data.homeInfra?.snapshot ?? null;
    const hosts = snap
      ? Array.isArray(snap.nodes) && snap.nodes.length > 0
        ? snap.nodes
        : (snap.pveHosts ?? [])
      : [];
    const hasMultiSite = snap
      ? snap.sites.length > 1 || snap.sites.some((s) => (s.devices?.length ?? 0) > 0)
      : false;
    const isComputeCluster = snap
      ? Boolean(data.homeInfra?.sharedSpace) ||
        Boolean(snap.scheduler) ||
        (snap.userResources?.length ?? 0) > 0 ||
        (!hasMultiSite && hosts.some((h) => (h.gpus?.length ?? 0) > 0))
      : false;
    const snapHasFleet =
      !isComputeCluster &&
      hosts.length > 0 &&
      hosts.some(
        (h) =>
          Boolean(h.powerState) ||
          Boolean(h.remoteUrl) ||
          Boolean(h.chipModel) ||
          typeof h.netRxMbps === "number" ||
          typeof h.diskFreeGib === "number" ||
          (h.gpus?.length ?? 0) > 0,
      );
    const showSplitFleetAndNetwork =
      snapHasFleet || Boolean(!snap && homeSummary?.hasFleetMonitor) || currentView === "fleet";

    if (showSplitFleetAndNetwork) {
      let fleetBadge = "";
      let fleetDot: HealthState = "unknown";
      let netBadge = "";
      let netDot: HealthState = data.homeInfra?.overallState ?? homeSummary?.overallState ?? "unknown";

      if (snap && hosts.length > 0) {
        let onlineH = 0;
        let sleepH = 0;
        let offlineH = 0;
        for (const h of hosts) {
          if (h.powerState === "sleeping") sleepH += 1;
          else if (h.powerState === "offline" || !h.ok) offlineH += 1;
          else onlineH += 1;
        }
        fleetBadge = `${onlineH + sleepH}/${hosts.length}`;
        fleetDot =
          data.homeInfra?.isStale
            ? "outage"
            : offlineH > 0
              ? "outage"
              : "operational";

        const ownedSites = snap.sites.filter((s) => !s.managedFriend);
        const ownedTotalDevs = ownedSites.reduce((acc, s) => acc + (s.deviceTotal || 0), 0);
        const ownedOnlineDevs = ownedSites.reduce((acc, s) => acc + (s.deviceOnline || 0), 0);
        if (ownedTotalDevs > 0) {
          netBadge = `${ownedOnlineDevs}/${ownedTotalDevs}`;
        } else if (snap.localNodes.length > 0) {
          const okLocal = snap.localNodes.filter((n) => n.ok || n.powerState === "sleeping").length;
          netBadge = `${okLocal}/${snap.localNodes.length}`;
        }
      } else if (homeSummary) {
        const fTotal = homeSummary.fleetTotalHosts ?? 0;
        const fHealthy = (homeSummary.fleetOnlineHosts ?? 0) + (homeSummary.fleetSleepingHosts ?? 0);
        if (fTotal > 0) fleetBadge = `${fHealthy}/${fTotal}`;
        fleetDot = homeSummary.fleetState ?? homeSummary.overallState;
        const nTotal = homeSummary.networkTotalNodes ?? homeSummary.totalNodes;
        const nOnline = homeSummary.networkOnlineNodes ?? homeSummary.onlineNodes;
        if (nTotal > 0) netBadge = `${nOnline}/${nTotal}`;
      }

      items.push({
        view: "fleet",
        href: "/fleet",
        label: tr("全舰队主机负载", "Fleet Host Monitor"),
        shortLabel: tr("主机负载", "Fleet Hosts"),
        subtitle: tr("工作站、Mac 与 NAS 实时算力、GPU 功耗与 S4 休眠", "Live CPU, GPU, power, disk & S4 sleep across hosts"),
        ...(fleetBadge ? { badge: fleetBadge } : {}),
        dotState: fleetDot,
      });

      items.push({
        view: "home-infra",
        href: "/home-infra",
        label: tr("家庭与多站点网络", "Home & Multi-Site Network"),
        shortLabel: tr("家庭网络", "Home Network"),
        subtitle: tr("多站点 WAN 出口、UniFi 拓扑图、设备台账与异机备份", "Multi-site WAN, UniFi topology, inventory & backups"),
        ...(netBadge ? { badge: netBadge } : {}),
        dotState: netDot,
      });
    } else {
      let badge = "";
      let dotState: HealthState = "unknown";
      if (data.homeInfra) {
        dotState = data.homeInfra.overallState;
        if (snap) {
          const totalNodes = snap.localNodes.length;
          const onlineNodes = snap.localNodes.filter((n) => n.ok || n.powerState === "sleeping").length;
          if (totalNodes > 0) {
            badge = `${onlineNodes}/${totalNodes}`;
          }
        }
      } else if (homeSummary) {
        dotState = homeSummary.overallState;
        if (homeSummary.totalNodes > 0) {
          badge = `${homeSummary.onlineNodes}/${homeSummary.totalNodes}`;
        }
      }
      items.push({
        view: "home-infra",
        href: "/home-infra",
        label: tr("家庭与私有设备", "Home & Private Devices"),
        shortLabel: tr("家庭与设备", "Home & Infra"),
        subtitle: tr("多站点家庭网络、宿主机与私有监控", "Multi-site LAN, hosts & private endpoints"),
        ...(badge ? { badge } : {}),
        dotState,
      });
    }
  }

  const acSummary = data.privateSpacesSummary?.autoCast;
  if (data.autoCast || acSummary || currentView === "autocast") {
    const ac = data.autoCast;
    const acctCount = ac ? (ac.matrix?.accounts.length ?? 0) : (acSummary?.accountCount ?? 0);
    const liveEps = ac ? ac.funnel.liveTotalEpisodes : (acSummary?.liveTotalEpisodes ?? 0);
    const sealedEps = ac ? ac.funnel.sealedEpisodes : (acSummary?.sealedEpisodes ?? 0);
    const epRatio = liveEps > 0 ? `${liveEps}/${sealedEps || liveEps}` : "";
    const badge = acctCount > 1 && epRatio ? `${acctCount} · ${epRatio}` : epRatio;
    items.push({
      view: "autocast",
      href: "/autocast",
      label: tr("内容矩阵产线", "Content Matrix"),
      shortLabel: tr("内容矩阵", "Matrix"),
      subtitle: tr("多账号矩阵、多主题库存与播放总控", "Multi-account & multi-topic content matrix"),
      ...(badge ? { badge } : {}),
      dotState: ac?.overallState ?? acSummary?.overallState ?? "unknown",
    });
  }

  return items;
}

export function buildTopbarNavHtml(
  data: StatusResponse,
  currentView: ActiveView,
  opts: { privateMenuOpen?: boolean } = {},
): string {
  const isAdmin = data.isAdmin !== false;
  const parts: string[] = [];

  // 1. Public / Cloud Overview
  const publicLabel = isAdmin ? tr("云端服务与成本", "Services & Cost") : tr("公开服务可用性", "Public Status");
  parts.push(
    `<a class="nav-link" href="/" data-nav-view="status" ${currentView === "status" ? 'aria-current="page"' : ""}><span class="nav-dot status-${esc(data.overallState)}"></span><span>${esc(publicLabel)}</span></a>`,
  );

  // 2. Multi-member Shared Spaces (team / lab dashboards)
  for (const sp of data.sharedSpaces ?? []) {
    const spView: ActiveView = `space:${sp.slug}`;
    const spTitle = sp.canManage
      ? tr(`${sp.name}（多人共享 · 空间管理）`, `${sp.name} (Shared Space · Admin)`)
      : tr(`${sp.name}（多人共享 · 只读查看）`, `${sp.name} (Shared Space · Read-Only)`);
    parts.push(
      `<a class="nav-link" href="/spaces/${esc(sp.slug)}" data-nav-view="${esc(spView)}" title="${esc(spTitle)}" ${currentView === spView ? 'aria-current="page"' : ""}><span class="nav-dot status-${esc(sp.overallState)}"></span>${NAV_GROUP_ICON_SVG}<span>${esc(sp.name)}</span></a>`,
    );
  }

  // 3. Unified Personal Private Spaces Entry (O(1) topbar footprint regardless of how many personal dashboards exist)
  const privateItems = collectPrivateSpaceMenuItems(data, currentView);
  if (privateItems.length === 1) {
    const only = privateItems[0]!;
    const singleLabel = tr("私人空间", "Private Space");
    parts.push(
      `<a class="nav-link" href="${esc(only.href)}" data-nav-view="${esc(only.view)}" title="${esc(only.label)}" ${currentView === only.view ? 'aria-current="page"' : ""}><span class="nav-dot status-${esc(only.dotState)}"></span>${NAV_LOCK_ICON_SVG}<span>${esc(singleLabel)}</span></a>`,
    );
  } else if (privateItems.length >= 2) {
    const activePrivate = privateItems.find((it) => it.view === currentView);
    const worstState = aggregateWorstHealthState(privateItems.map((it) => it.dotState));
    const isOpen = Boolean(opts.privateMenuOpen);
    const triggerLabel = activePrivate
      ? `${tr("私人空间", "Private")} · ${activePrivate.shortLabel}`
      : tr("私人空间", "Private");
    const triggerTitle = tr(
      `切换我的私人大屏（共 ${privateItems.length} 个）`,
      `Switch personal private dashboards (${privateItems.length})`,
    );
    const menuHeader = tr("我的私人大屏（加密隔离）", "My Private Dashboards (Encrypted)");

    const menuItemsHtml = privateItems
      .map((it) => {
        const isCurrent = it.view === currentView;
        return `<a class="nav-menu-item${isCurrent ? " is-current" : ""}" role="menuitem" href="${esc(it.href)}" data-nav-view="${esc(it.view)}" ${isCurrent ? 'aria-current="page"' : ""}>
          <span class="nav-menu-item-main">
            <span class="nav-menu-title-row">
              <span class="nav-dot status-${esc(it.dotState)}"></span>
              <span class="nav-menu-title">${esc(it.label)}</span>
              ${it.badge ? `<span class="nav-menu-badge mono">${esc(it.badge)}</span>` : ""}
            </span>
            <span class="nav-menu-sub">${esc(it.subtitle)}</span>
          </span>
          <span class="nav-menu-check-slot">${isCurrent ? NAV_CHECK_SVG : ""}</span>
        </a>`;
      })
      .join("");

    parts.push(
      `<div class="nav-dropdown${isOpen ? " is-open" : ""}" data-private-nav-dropdown>
        <button type="button" class="nav-link nav-dropdown-trigger${activePrivate ? " is-active" : ""}" data-private-menu-toggle aria-haspopup="menu" aria-expanded="${isOpen ? "true" : "false"}" title="${esc(triggerTitle)}">
          <span class="nav-dot status-${esc(activePrivate ? activePrivate.dotState : worstState)}"></span>
          ${NAV_LOCK_ICON_SVG}
          <span>${esc(triggerLabel)}</span>
          ${!activePrivate ? `<span class="nav-count-pill">${privateItems.length}</span>` : ""}
          ${NAV_CHEVRON_SVG}
        </button>
        <div class="nav-dropdown-menu" role="menu" ${isOpen ? "" : "hidden"}>
          <div class="nav-dropdown-header">${esc(menuHeader)}</div>
          ${menuItemsHtml}
        </div>
      </div>`,
    );
  }

  // 4. Global Alerts (platform admin only)
  if (isAdmin) {
    parts.push(
      `<a class="nav-link" href="/alerts" data-nav-view="alerts" ${currentView === "alerts" ? 'aria-current="page"' : ""}><span>${esc(tr("告警与通知", "Alerts"))}</span></a>`,
    );
  }

  // 5. Compact "+ Shared Space" creation button (keeps topbar concise)
  if (data.canCreateSharedSpace) {
    const newSpaceTitle = tr(
      "上架多人共享状态大屏（如课题组计算资源）",
      "Create a shared multi-member status dashboard",
    );
    parts.push(
      `<a class="nav-link nav-link-icon" href="/spaces/new" data-nav-view="new-space" title="${esc(newSpaceTitle)}" aria-label="${esc(newSpaceTitle)}" ${currentView === "new-space" ? 'aria-current="page"' : ""}>${NAV_PLUS_SVG}<span class="nav-plus-text">${esc(tr("共享大屏", "Shared"))}</span></a>`,
    );
  }

  return parts.join("");
}
