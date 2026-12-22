import type { HealthState, HomeInfraView } from "../../src/types.ts";
import {
  bindTopologyCanvasInteractions,
  renderBlueprintFrameHeader,
  resetTopologyCanvasPan,
} from "../shared/blueprint-topology.ts";
import { badgeClassForState, esc, fmtLocalTime, infraStateLabel } from "../shared/format.ts";
import { localizeDynamicText, tr } from "../shared/i18n.ts";
import { resolveSnapshotHosts } from "./compute-coordination.ts";
import {
  buildHomeTopologyGraph,
  buildMultiSiteTopologyGraph,
  buildSingleSiteTopologyGraph,
  countExpandableHomeAps,
} from "./graph-builder.ts";
import { combineWorstState } from "./layout.ts";
import {
  computeFleetAggregatedStats,
  fmtNetThroughput,
  fmtStorageGib,
  renderBackupsSection,
  renderClusterCoordinationSection,
  renderClusterServicesStrip,
  renderFleetHostMonitorSection,
  renderInspectorPanel,
  renderInventorySection,
  renderOpsSplitSection,
  renderStoragePoolsSection,
  renderTenantAccessPanel,
  renderUserResourcesSection,
  shouldRenderFleetHostMonitor,
  visibilityModeLabelZh,
} from "./panels.ts";
import { renderTopologySvg } from "./svg-renderer.ts";
import { resolveEffectiveTopology } from "./topology-config.ts";
import type {
  FleetHostFilter,
  HomeInfraPageState,
  HomeInfraRenderCallbacks,
  InventoryDomainFilter,
  TopoGraph,
  TopoOrientation,
  UserResourceSortBy,
} from "./types.ts";

export {
  buildHomeTopologyGraph,
  buildMultiSiteTopologyGraph,
  buildSingleSiteTopologyGraph,
  countExpandableHomeAps,
};
export type {
  HomeInfraPageState,
  HomeInfraRenderCallbacks,
  InventoryDomainFilter,
  TopoEdge,
  TopoGraph,
  TopoLayoutPreference,
  TopoMetric,
  TopoNode,
  TopoNodeKind,
  TopoOrientation,
  TopoZoom,
} from "./types.ts";

function bindCommonTenantActions(
  root: HTMLElement,
  state: HomeInfraPageState,
  callbacks: HomeInfraRenderCallbacks,
): void {
  root.querySelectorAll<HTMLButtonElement>("[data-switch-private-view]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const target = btn.dataset.switchPrivateView;
      if ((target === "fleet" || target === "home-infra") && callbacks.onNavigatePrivateView) {
        callbacks.onNavigatePrivateView(target);
      }
    });
  });

  const testBtn = root.querySelector<HTMLButtonElement>("#test-home-infra-alert-btn");
  testBtn?.addEventListener("click", async () => {
    await callbacks.onTestAlert(testBtn);
  });

  root.querySelector<HTMLButtonElement>("#toggle-tenant-access-btn")?.addEventListener("click", () => {
    state.showTenantAccess = !state.showTenantAccess;
    if (!state.showTenantAccess) state.newTokenPlaintext = null;
    callbacks.onStateChange();
  });

  const createBtn = root.querySelector<HTMLButtonElement>("#create-tenant-token-btn");
  createBtn?.addEventListener("click", async () => {
    if (!callbacks.onCreateToken) return;
    const input = root.querySelector<HTMLInputElement>("#new-tenant-token-label");
    const label = input?.value?.trim() || "private-probe";
    createBtn.disabled = true;
    createBtn.textContent = tr("生成中…", "Generating…");
    try {
      await callbacks.onCreateToken(label, ["home_infra", "autocast"]);
    } finally {
      createBtn.disabled = false;
      createBtn.textContent = tr("生成令牌与安装命令", "Generate Token & Install Cmd");
    }
  });

  const demoBtn = root.querySelector<HTMLButtonElement>("#load-demo-snapshot-btn");
  demoBtn?.addEventListener("click", async () => {
    if (!callbacks.onLoadDemoSnapshot) return;
    demoBtn.disabled = true;
    demoBtn.textContent = tr("生成预览中…", "Generating preview…");
    try {
      await callbacks.onLoadDemoSnapshot();
    } finally {
      demoBtn.disabled = false;
      demoBtn.textContent = tr("一键预览示例拓扑", "Preview Sample Topology");
    }
  });

  const clearDemoBtn = root.querySelector<HTMLButtonElement>("#clear-demo-snapshot-btn");
  clearDemoBtn?.addEventListener("click", async () => {
    if (!callbacks.onClearDemoSnapshot) return;
    clearDemoBtn.disabled = true;
    clearDemoBtn.textContent = tr("清除中…", "Clearing…");
    try {
      await callbacks.onClearDemoSnapshot();
    } finally {
      clearDemoBtn.disabled = false;
      clearDemoBtn.textContent = tr("清除示例恢复空白", "Clear Sample Preview");
    }
  });

  const saveCloudBtn = root.querySelector<HTMLButtonElement>("#save-cloud-targets-btn");
  saveCloudBtn?.addEventListener("click", async () => {
    if (!callbacks.onSaveCloudTargets) return;
    const siteInput = root.querySelector<HTMLInputElement>("#cloud-targets-site-name");
    const listArea = root.querySelector<HTMLTextAreaElement>("#cloud-targets-textarea");
    saveCloudBtn.disabled = true;
    saveCloudBtn.textContent = tr("保存并探测中…", "Saving & probing…");
    try {
      await callbacks.onSaveCloudTargets(siteInput?.value?.trim() ?? "", listArea?.value ?? "");
    } finally {
      saveCloudBtn.disabled = false;
      saveCloudBtn.textContent = tr("保存并立即探测", "Save & Probe Now");
    }
  });

  root.querySelectorAll<HTMLButtonElement>("[data-copy-text]").forEach((btn) => {
    btn.addEventListener("click", async (e) => {
      e.stopPropagation();
      const text = btn.dataset.copyText ?? "";
      if (!text) return;
      const origLabel = btn.textContent || tr("复制", "Copy");
      try {
        await navigator.clipboard.writeText(text);
        btn.textContent = tr("已复制 ✓", "Copied ✓");
        setTimeout(() => {
          btn.textContent = origLabel;
        }, 1800);
      } catch {
        state.notice = tr("浏览器剪贴板受限，请直接选中命令文本复制。", "Clipboard access restricted; select and copy the command directly.");
        callbacks.onStateChange();
      }
    });
  });

  root.querySelectorAll<HTMLButtonElement>("[data-revoke-tenant-token]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const tokenId = btn.dataset.revokeTenantToken;
      if (!tokenId || !callbacks.onRevokeToken) return;
      btn.disabled = true;
      await callbacks.onRevokeToken(tokenId);
    });
  });

  root.querySelector<HTMLButtonElement>("#open-create-shared-space-btn")?.addEventListener("click", () => {
    callbacks.onOpenCreateSharedSpace?.();
  });

  const saveSharedBtn = root.querySelector<HTMLButtonElement>("#save-shared-space-settings-btn");
  saveSharedBtn?.addEventListener("click", async () => {
    if (!callbacks.onSaveSharedSpaceSettings) return;
    const name = root.querySelector<HTMLInputElement>("#shared-space-name-input")?.value?.trim() ?? "";
    const description = root.querySelector<HTMLInputElement>("#shared-space-desc-input")?.value?.trim() ?? "";
    const visibilityMode =
      (root.querySelector("#shared-space-visibility-select") as unknown as { value?: string } | null)?.value ??
      "internal_members";
    const viewerDomains = root.querySelector<HTMLInputElement>("#shared-space-domains-input")?.value ?? "";
    const hideIpForViewers = Boolean(
      root.querySelector<HTMLInputElement>("#shared-space-hide-ip-checkbox")?.checked,
    );
    saveSharedBtn.disabled = true;
    saveSharedBtn.textContent = tr("保存中…", "Saving…");
    try {
      await callbacks.onSaveSharedSpaceSettings({
        name,
        description,
        visibilityMode,
        viewerDomains,
        hideIpForViewers,
      });
    } finally {
      saveSharedBtn.disabled = false;
      saveSharedBtn.textContent = tr("保存范围与脱敏设置", "Save Visibility & Privacy");
    }
  });

  const addMemberBtn = root.querySelector<HTMLButtonElement>("#add-shared-space-member-btn");
  addMemberBtn?.addEventListener("click", async () => {
    if (!callbacks.onAddSharedSpaceMembers) return;
    const emails = root.querySelector<HTMLInputElement>("#shared-space-member-emails-input")?.value?.trim() ?? "";
    const role =
      (root.querySelector("#shared-space-member-role-select") as unknown as { value?: string } | null)?.value === "admin"
        ? "admin"
        : "viewer";
    if (!emails) return;
    addMemberBtn.disabled = true;
    try {
      await callbacks.onAddSharedSpaceMembers(emails, role);
    } finally {
      addMemberBtn.disabled = false;
    }
  });

  root.querySelectorAll<HTMLButtonElement>("[data-toggle-shared-member]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const email = btn.dataset.toggleSharedMember;
      const nextRole = btn.dataset.nextRole === "admin" ? "admin" : "viewer";
      if (!email || !callbacks.onAddSharedSpaceMembers) return;
      btn.disabled = true;
      await callbacks.onAddSharedSpaceMembers(email, nextRole);
    });
  });

  root.querySelectorAll<HTMLButtonElement>("[data-remove-shared-member]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const email = btn.dataset.removeSharedMember;
      if (!email || !callbacks.onRemoveSharedSpaceMember) return;
      btn.disabled = true;
      await callbacks.onRemoveSharedSpaceMember(email);
    });
  });

  root.querySelectorAll<HTMLButtonElement>("[data-remove-collector]").forEach((btn) => {
    btn.addEventListener("click", async (e) => {
      e.stopPropagation();
      const host = btn.dataset.removeCollector;
      if (!host || !callbacks.onRemoveCollectorHost) return;
      btn.disabled = true;
      await callbacks.onRemoveCollectorHost(host);
    });
  });

  const deleteSpaceBtn = root.querySelector<HTMLButtonElement>("#delete-shared-space-btn");
  deleteSpaceBtn?.addEventListener("click", async () => {
    if (!callbacks.onDeleteSharedSpace) return;
    if (
      !window.confirm(
        tr(
          "确定删除此多人共享大屏及其所有上报令牌与快照数据吗？该操作不可撤销。",
          "Delete this shared dashboard along with all ingest tokens and snapshots? This cannot be undone.",
        ),
      )
    ) {
      return;
    }
    deleteSpaceBtn.disabled = true;
    await callbacks.onDeleteSharedSpace();
  });
}

const HOME_TAB_ORDER_STORAGE_KEY = "opl_status_home_tab_order_v1";

export function applyTabOrder<T extends { id: string }>(tabs: T[], savedOrder: readonly string[]): T[] {
  if (!savedOrder || savedOrder.length === 0) return tabs;
  const byId = new Map(tabs.map((t) => [t.id, t]));
  const ordered: T[] = [];
  for (const id of savedOrder) {
    const item = byId.get(id);
    if (item) {
      ordered.push(item);
      byId.delete(id);
    }
  }
  for (const t of tabs) {
    if (byId.has(t.id)) ordered.push(t);
  }
  return ordered;
}

function persistTabOrder(order: string[]): void {
  try {
    if (order.length === 0) {
      window.localStorage.removeItem(HOME_TAB_ORDER_STORAGE_KEY);
    } else {
      window.localStorage.setItem(HOME_TAB_ORDER_STORAGE_KEY, JSON.stringify(order));
    }
  } catch {
    // Ignore storage quota / privacy mode errors
  }
}

function resolveEffectiveOrientation(state: HomeInfraPageState): TopoOrientation {
  if (state.layoutMode === "vertical" || state.layoutMode === "horizontal") {
    return state.layoutMode;
  }
  return state.activeTab === "multi-site" ? "horizontal" : "vertical";
}

export function renderFleetMonitorPage(
  root: HTMLElement,
  data: { generatedAt: string; homeInfra: HomeInfraView },
  state: HomeInfraPageState,
  callbacks: HomeInfraRenderCallbacks,
): void {
  const hi = data.homeInfra;
  const snap = hi.snapshot;
  const stats = snap ? computeFleetAggregatedStats(snap) : null;
  const fleetOverallState: HealthState = !snap
    ? "unknown"
    : hi.isStale
      ? "outage"
      : stats!.overallFleetState;

  const overallBadge = `<span class="badge ${badgeClassForState(fleetOverallState)}">${esc(infraStateLabel(fleetOverallState))}</span>`;
  const heartbeatBadge =
    hi.staleMinutes === null
      ? `<span class="badge badge-neutral">${esc(tr("待采集器首次上报", "Awaiting First Push"))}</span>`
      : hi.isStale
        ? `<span class="badge badge-bad">${esc(tr(`心跳失联 ${hi.staleMinutes.toFixed(0)} 分钟（阈值 ${hi.staleThresholdMinutes}m）`, `Heartbeat stale ${hi.staleMinutes.toFixed(0)}m (threshold ${hi.staleThresholdMinutes}m)`))}</span>`
        : `<span class="badge badge-ok">${esc(tr(`心跳 ${hi.staleMinutes.toFixed(1)} 分钟前`, `Heartbeat ${hi.staleMinutes.toFixed(1)}m ago`))}</span>`;

  const noticeHtml = state.notice
    ? `<div class="notice-bar home-notice-bar" role="status">${esc(localizeDynamicText(state.notice))}</div>`
    : "";

  const tokenCount = hi.tenantSpace?.tokens.length ?? 0;
  const scopeBadgeHtml = `<span class="badge badge-neutral">${esc(tr(`私人自管 · 仅 ${hi.ownerEmail} 可见 · AES-256-GCM`, `Private Vault · Only ${hi.ownerEmail} · AES-256-GCM`))}</span>`;
  const crossViewBtnHtml = callbacks.onNavigatePrivateView
    ? `<button type="button" class="btn btn-sm" data-switch-private-view="home-infra">${esc(tr("家庭与多站点网络 →", "Home & Multi-Site Network →"))}</button>`
    : "";

  const headerHtml = `
    <section class="home-page-head">
      <div class="home-page-title-block">
        <div class="region-title-row">
          <h1>${esc(tr("全舰队主机实时监控", "Fleet Real-Time Host Monitor"))}</h1>
          ${scopeBadgeHtml}
          ${overallBadge}
        </div>
        <p class="region-subtitle">${esc(
          tr(
            "主力工作站、CUDA 算力节点、Mac 阵列与 NAS 宿主机的单点零重复遥测 · S4 正常休眠免误告警",
            "Zero-duplication live telemetry across flagship workstations, CUDA nodes, Mac array, and NAS hosts · S4 hibernation exempt from alerts",
          ),
        )}</p>
      </div>
      <div class="home-page-actions">
        ${heartbeatBadge}
        ${crossViewBtnHtml}
        <button type="button" id="toggle-tenant-access-btn" class="btn btn-sm ${state.showTenantAccess || !snap ? "btn-toggle-active" : ""}">${esc(tr(`接入向导与凭证 (${tokenCount})`, `Setup & Tokens (${tokenCount})`))}</button>
        <button type="button" id="test-home-infra-alert-btn" class="btn btn-sm">${esc(tr("测试私人告警", "Test Private Alert"))}</button>
      </div>
    </section>
  `;

  if (!snap || !stats || stats.allHosts.length === 0) {
    root.innerHTML = `
      ${headerHtml}
      ${noticeHtml}
      ${renderTenantAccessPanel(hi, state)}
      <section class="section-card">
        <h2>${esc(tr("等待全舰队聚合守护首次上报", "Awaiting Initial Fleet Telemetry Push"))}</h2>
        <p class="home-empty-hint">${tr(
          "请确认局域网主控节点上的 <code>opl-fleet-status-telemetry</code> 守护已启动，或签发上方 <code>opls_</code> 令牌完成配置。",
          "Verify the <code>opl-fleet-status-telemetry</code> aggregator is running on your LAN hub, or issue an <code>opls_</code> token above.",
        )}</p>
      </section>
    `;
    bindCommonTenantActions(root, state, callbacks);
    return;
  }

  const memUsedPct =
    stats.onlineRamGib > 0 ? Math.round((stats.onlineRamUsedGib / stats.onlineRamGib) * 100) : 0;
  const diskUsedPct =
    stats.totalDiskTotalGib > 0
      ? Math.round(((stats.totalDiskTotalGib - stats.totalDiskFreeGib) / stats.totalDiskTotalGib) * 100)
      : 0;

  const metricRailHtml = `
    <section class="home-metric-rail" aria-label="${esc(tr("全舰队算力与运行态势指标", "Fleet Compute & Availability Summary"))}">
      <div class="rail-cell">
        <div class="rail-head">
          <span>${esc(tr("主机在线与休眠态势", "Host Power & Availability"))}</span>
          <span class="badge ${stats.offlineCount > 0 ? "badge-bad" : "badge-ok"}">${esc(
            stats.offlineCount > 0
              ? tr(`失联 ${stats.offlineCount} 台`, `${stats.offlineCount} Offline`)
              : tr("零异常失联", "0 Faults"),
          )}</span>
        </div>
        <div class="rail-val tabular">${esc(tr(`在线 ${stats.onlineCount} / ${stats.allHosts.length} 台`, `${stats.onlineCount} / ${stats.allHosts.length} Online`))}</div>
        <div class="rail-sub">${esc(
          stats.sleepingCount > 0
            ? tr(`另有 ${stats.sleepingCount} 台正常 S4 / 待机休眠（免误告警）`, `+${stats.sleepingCount} hosts in normal S4 / standby sleep (no alert)`)
            : tr(`采集节点 ${localizeDynamicText(snap.collectorHost)} · 实时心跳正常`, `Collector ${localizeDynamicText(snap.collectorHost)} · Live heartbeat OK`),
        )}</div>
      </div>
      <div class="rail-cell">
        <div class="rail-head">
          <span>${esc(tr("活跃 CPU 与内存总池", "Active CPU & Memory Pool"))}</span>
          <span class="badge ${memUsedPct >= 88 ? "badge-warn" : "badge-ok"}">${esc(tr(`活跃内存 ${memUsedPct}%`, `Active RAM ${memUsedPct}%`))}</span>
        </div>
        <div class="rail-val tabular">${esc(
          stats.totalCores > 0
            ? tr(`在线 ${stats.onlineCores} / ${stats.totalCores} 核`, `${stats.onlineCores} / ${stats.totalCores} Cores Up`)
            : tr(`${stats.onlineCount} 台活跃`, `${stats.onlineCount} Active`),
        )}</div>
        <div class="rail-sub">${esc(
          stats.totalRamGib > 0
            ? tr(
                `活跃内存 ${stats.onlineRamUsedGib.toFixed(0)} / ${stats.onlineRamGib.toFixed(0)} GiB（全舰队总池 ${stats.totalRamGib.toFixed(0)} GiB）`,
                `Active RAM ${stats.onlineRamUsedGib.toFixed(0)} / ${stats.onlineRamGib.toFixed(0)} GiB (Fleet total ${stats.totalRamGib.toFixed(0)} GiB)`,
              )
            : tr("汇总在线主机实时多核与物理内存", "Aggregated live CPU cores and physical RAM across online hosts"),
        )}</div>
      </div>
      <div class="rail-cell">
        <div class="rail-head">
          <span>${esc(tr("独显与统一 GPU 算力", "Discrete & Unified GPUs"))}</span>
          <span class="badge ${stats.discreteGpuCount > 0 ? (stats.onlineDiscreteGpuCount > 0 ? "badge-ok" : "badge-sleeping") : "badge-neutral"}">${esc(
            stats.totalGpuPowerW > 0
              ? `${stats.totalGpuPowerW.toFixed(0)} W`
              : stats.discreteGpuCount > 0
                ? tr("S4 零功耗", "S4 Standby")
                : "Apple Silicon",
          )}</span>
        </div>
        <div class="rail-val tabular">${esc(
          stats.discreteGpuCount > 0
            ? tr(`独显 ${stats.onlineDiscreteGpuCount} / ${stats.discreteGpuCount} 在线`, `${stats.onlineDiscreteGpuCount} / ${stats.discreteGpuCount} dGPUs Up`)
            : tr(`Apple GPU ${stats.appleGpuCount} 台`, `${stats.appleGpuCount} Apple GPUs`),
        )}</div>
        <div class="rail-sub">${esc(
          tr(
            `含 ${stats.appleGpuCount} 台 Apple Silicon 统一内存主机${stats.totalGpuPowerW > 0 ? ` · 独显实时功耗 ${stats.totalGpuPowerW.toFixed(0)}W` : " · 空闲 CUDA 工作站自动 S4 省电"}`,
            `Incl. ${stats.appleGpuCount} Apple unified-memory hosts${stats.totalGpuPowerW > 0 ? ` · Live dGPU draw ${stats.totalGpuPowerW.toFixed(0)}W` : " · Idle CUDA nodes in S4 sleep"}`,
          ),
        )}</div>
      </div>
      <div class="rail-cell">
        <div class="rail-head">
          <span>${esc(tr("可用磁盘与实时吞吐", "Free Disk & Live Throughput"))}</span>
          <span class="badge ${diskUsedPct >= 88 ? "badge-warn" : "badge-ok"}">${esc(tr(`总盘已用 ${diskUsedPct}%`, `Disk ${diskUsedPct}%`))}</span>
        </div>
        <div class="rail-val tabular">${esc(
          stats.totalDiskTotalGib > 0
            ? tr(`余 ${fmtStorageGib(stats.totalDiskFreeGib)}`, `${fmtStorageGib(stats.totalDiskFreeGib)} Free`)
            : `↓ ${fmtNetThroughput(stats.totalRxMbps)}`,
        )}</div>
        <div class="rail-sub">${esc(
          tr(
            `总盘容量 ${fmtStorageGib(stats.totalDiskTotalGib)} · 网卡总吞吐 ↓ ${fmtNetThroughput(stats.totalRxMbps)} / ↑ ${fmtNetThroughput(stats.totalTxMbps)}`,
            `Total capacity ${fmtStorageGib(stats.totalDiskTotalGib)} · Live NIC ↓ ${fmtNetThroughput(stats.totalRxMbps)} / ↑ ${fmtNetThroughput(stats.totalTxMbps)}`,
          ),
        )}</div>
      </div>
    </section>
  `;

  root.innerHTML = [
    headerHtml,
    noticeHtml,
    state.showTenantAccess ? renderTenantAccessPanel(hi, state) : "",
    metricRailHtml,
    renderFleetHostMonitorSection(snap, {
      filter: state.fleetHostFilter ?? "all",
      generatedAt: data.generatedAt,
      standalonePage: true,
    }),
  ].join("");

  bindCommonTenantActions(root, state, callbacks);
  root.querySelectorAll<HTMLButtonElement>("[data-fleet-filter]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const next = (btn.dataset.fleetFilter as FleetHostFilter) || "all";
      if (next !== (state.fleetHostFilter ?? "all")) {
        state.fleetHostFilter = next;
        callbacks.onStateChange();
      }
    });
  });
}

export function renderHomeInfraPage(
  root: HTMLElement,
  data: { generatedAt: string; homeInfra: HomeInfraView },
  state: HomeInfraPageState,
  buildDateSeriesFn: (days: number, endIso: string) => string[],
  callbacks: HomeInfraRenderCallbacks,
): void {
  const hi = data.homeInfra;
  const snap = hi.snapshot;
  const resolved = resolveEffectiveTopology(snap?.topologyConfig);

  const prevCanvas = root.querySelector<HTMLElement>("#topo-canvas-scroll");
  const prevScroll =
    prevCanvas && prevCanvas.dataset.tab === state.activeTab
      ? { left: prevCanvas.scrollLeft, top: prevCanvas.scrollTop }
      : null;
  const prevSecondaryFold = root.querySelector<HTMLDetailsElement>("#compute-topo-inventory-fold");
  const prevSecondaryOpen = prevSecondaryFold ? prevSecondaryFold.open : Boolean(state.computeFoldOpen);

  const overallBadge = `<span class="badge ${badgeClassForState(hi.overallState)}">${esc(infraStateLabel(hi.overallState))}</span>`;
  const heartbeatBadge =
    hi.staleMinutes === null
      ? `<span class="badge badge-neutral">${esc(tr("待采集器首次上报", "Awaiting First Push"))}</span>`
      : hi.isStale
        ? `<span class="badge badge-bad">${esc(tr(`心跳失联 ${hi.staleMinutes.toFixed(0)} 分钟（阈值 ${hi.staleThresholdMinutes}m）`, `Heartbeat stale ${hi.staleMinutes.toFixed(0)}m (threshold ${hi.staleThresholdMinutes}m)`))}</span>`
        : `<span class="badge badge-ok">${esc(tr(`心跳 ${hi.staleMinutes.toFixed(1)} 分钟前`, `Heartbeat ${hi.staleMinutes.toFixed(1)}m ago`))}</span>`;

  const noticeHtml = state.notice
    ? `<div class="notice-bar home-notice-bar" role="status">${esc(localizeDynamicText(state.notice))}</div>`
    : "";

  const ownedSiteNames = snap
    ? snap.sites
        .filter((s) => !s.managedFriend)
        .map((s) => localizeDynamicText(resolved.resolveSiteDisplayName(s.name)))
        .join(" · ")
    : "";
  const shared = hi.sharedSpace;
  const canManage = shared ? shared.canManage : true;
  const tokenCount = hi.tenantSpace?.tokens.length ?? 0;
  const memberCount = shared?.members?.length ?? 0;

  const hasMultiSiteTopology = snap
    ? snap.sites.length > 1 || snap.sites.some((s) => (s.devices?.length ?? 0) > 0)
    : false;
  const hasGpuHost = snap
    ? ((snap.nodes && snap.nodes.length > 0 ? snap.nodes : snap.pveHosts) ?? []).some(
        (h) => (h.gpus?.length ?? 0) > 0,
      )
    : false;
  const isComputeClusterMode = snap
    ? Boolean(shared) ||
      Boolean(snap.scheduler) ||
      (snap.userResources?.length ?? 0) > 0 ||
      (!hasMultiSiteTopology && hasGpuHost)
    : false;
  const fleetMonitorAvailable = snap
    ? shouldRenderFleetHostMonitor(snap, { isComputeClusterMode })
    : false;

  const scopeBadgeHtml = shared
    ? `<span class="badge ${shared.canManage ? "badge-ok" : "badge-neutral"}">${esc(shared.canManage ? tr("多人共享 · 空间管理", "Shared Space · Admin") : tr("多人共享 · 只读查看", "Shared Space · Read-Only"))}</span><span class="badge badge-neutral">${esc(visibilityModeLabelZh(shared.visibilityMode))}</span>`
    : `<span class="badge badge-neutral">${esc(tr(`私人自管 · 仅 ${hi.ownerEmail} 可见 · AES-256-GCM`, `Private Vault · Only ${hi.ownerEmail} · AES-256-GCM`))}</span>`;

  const pageTitle = shared
    ? localizeDynamicText(shared.name)
    : !isComputeClusterMode && fleetMonitorAvailable
      ? tr("家庭与多站点网络", "Home & Multi-Site Network")
      : tr("我的私人监控空间", "My Private Monitoring Space");
  const pageSubtitle = shared
    ? (shared.description ? localizeDynamicText(shared.description) : "") ||
      (ownedSiteNames
        ? tr(`${ownedSiteNames} 共享算力、存储与多节点实时遥测`, `${ownedSiteNames} shared compute, storage, and multi-node live telemetry`)
        : tr("多人共享状态大屏 · 查看权限与管理权限严格分离", "Multi-member shared dashboard · Strict separation of read-only and admin permissions"))
    : ownedSiteNames
      ? tr(`${ownedSiteNames} 多站点网络拓扑、网关交换与异机备份实时遥测`, `${ownedSiteNames} multi-site network topology, gateways, switches, and offsite backup telemetry`)
      : tr("个人独立加密空间 · 查看与管理合一，支持网页直配探活或单文件探针上报", "Isolated encrypted personal vault · Configure HTTP probes directly or report LAN nodes via single-file agent");

  const crossViewBtnHtml =
    !shared && !isComputeClusterMode && fleetMonitorAvailable && callbacks.onNavigatePrivateView
      ? `<button type="button" class="btn btn-sm" data-switch-private-view="fleet">${esc(tr("全舰队主机负载 →", "Fleet Host Monitor →"))}</button>`
      : "";

  const manageButtonsHtml = canManage
    ? `
        ${crossViewBtnHtml}
        ${!shared && callbacks.onOpenCreateSharedSpace ? `<button type="button" id="open-create-shared-space-btn" class="btn btn-sm">${esc(tr("+ 上架共享大屏", "+ New Shared Space"))}</button>` : ""}
        <button type="button" id="toggle-tenant-access-btn" class="btn btn-sm ${state.showTenantAccess || !snap ? "btn-toggle-active" : ""}">${esc(shared ? tr(`空间管理与凭证 (${tokenCount} 令牌 · ${memberCount} 成员)`, `Space & Credentials (${tokenCount} tokens · ${memberCount} members)`) : tr(`接入向导与凭证 (${tokenCount})`, `Setup & Tokens (${tokenCount})`))}</button>
        <button type="button" id="test-home-infra-alert-btn" class="btn btn-sm">${esc(shared ? tr("测试空间告警", "Test Space Alert") : tr("测试私人告警", "Test Private Alert"))}</button>
      `
    : "";

  const headerHtml = `
    <section class="home-page-head">
      <div class="home-page-title-block">
        <div class="region-title-row">
          <h1>${esc(pageTitle)}</h1>
          ${scopeBadgeHtml}
          ${overallBadge}
        </div>
        <p class="region-subtitle">${esc(pageSubtitle)}</p>
      </div>
      <div class="home-page-actions">
        ${heartbeatBadge}
        ${manageButtonsHtml}
      </div>
    </section>
  `;

  if (!snap) {
    root.innerHTML = `
      ${headerHtml}
      ${noticeHtml}
      ${canManage ? renderTenantAccessPanel(hi, state) : ""}
      <section class="section-card">
        <h2>${esc(shared ? (canManage ? tr("等待共享大屏首次采集上报", "Awaiting Initial Shared Space Telemetry") : tr("该共享大屏正在等待空间管理员接入探针", "Awaiting Probe Setup by Space Admin")) : tr("等待你的私人采集器首次上报", "Awaiting Initial Private Telemetry Push"))}</h2>
        <p class="home-empty-hint">${
          shared
            ? canManage
              ? tr(
                  "你可以点击上方「一键预览算力集群示例」立即查看效果，或在算力节点部署单文件探针 <code>private-probe.py</code> 上报真实负载。",
                  "Click Preview Compute Cluster Sample above to explore the layout, or deploy <code>private-probe.py</code> on compute nodes to report live metrics.",
                )
              : tr(
                  "你已具备此多人共享大屏的只读查看权限；待空间管理员完成算力节点或服务探针接入后，此处将自动展示实时拓扑与资源占用。",
                  "You have read-only access to this shared dashboard. Live topology and resource utilization will appear automatically once an administrator connects probes.",
                )
            : tr(
                "你的个人加密空间已就绪（密钥与 OIDC <code>sub</code> 强绑定）。可在上方直接填写公网 URL 探活，或签发 <code>opls_</code> 令牌上报内网节点。",
                "Your personal encrypted vault is ready (key bound to OIDC <code>sub</code>). Add public HTTP targets above or issue an <code>opls_</code> token to push LAN telemetry.",
              )
        }</p>
      </section>
    `;
    bindCommonTenantActions(root, state, callbacks);
    return;
  }

  const coreBlueprintIds = new Set<string>([
    resolved.home.gateway.id,
    resolved.home.r76s1.id,
    resolved.home.router.id,
    resolved.home.r76s2.id,
    resolved.home.unas.id,
    resolved.home.rs422.id,
    resolved.home.haos.id,
    resolved.home.scrypted.id,
    resolved.home.ups.id,
    resolved.home.rps.id,
  ]);
  const fleetOnlyNodeIds =
    !shared && !isComputeClusterMode && fleetMonitorAvailable && hasMultiSiteTopology
      ? new Set<string>(
          resolveSnapshotHosts(snap)
            .filter(
              (h) =>
                Boolean(h.powerState || h.remoteUrl || h.chipModel) &&
                !(h.guests?.length) &&
                !coreBlueprintIds.has(h.nodeId || h.id) &&
                !coreBlueprintIds.has(h.id),
            )
            .flatMap((h) => [h.id, h.nodeId].filter(Boolean)),
        )
      : null;
  const effectiveSnap =
    fleetOnlyNodeIds && fleetOnlyNodeIds.size > 0
      ? {
          ...snap,
          localNodes: snap.localNodes.filter((n) => !fleetOnlyNodeIds.has(n.id)),
        }
      : snap;

  const ownedSites = effectiveSnap.sites.filter((s) => !s.managedFriend);
  const ownedOnlineSites = ownedSites.filter((s) => s.connected).length;
  const ownedOnlineDevs = ownedSites.reduce((acc, s) => acc + s.deviceOnline, 0);
  const ownedTotalDevs = ownedSites.reduce((acc, s) => acc + s.deviceTotal, 0);
  const nodesSleeping = effectiveSnap.localNodes.filter((n) => n.powerState === "sleeping").length;
  const nodesOk = effectiveSnap.localNodes.filter((n) => n.ok || n.powerState === "sleeping").length;
  const failingNode = effectiveSnap.localNodes.find((n) => !n.ok && n.powerState !== "sleeping");
  const backupsOk = effectiveSnap.backups.filter((b) => b.ok).length;
  const latestBackup = effectiveSnap.backups.find((b) => typeof b.ageHours === "number") ?? effectiveSnap.backups[0];
  const primaryHomeLabel = resolved.resolveSiteDisplayName(
    ownedSites.find((s) => s.name.toLowerCase().includes("home"))?.name ?? ownedSites[0]?.name ?? "home",
  );

  const hasWanMbps =
    typeof effectiveSnap.wan?.downloadMbps === "number" &&
    typeof effectiveSnap.wan?.uploadMbps === "number" &&
    (effectiveSnap.wan.downloadMbps > 0 || effectiveSnap.wan.uploadMbps > 0);
  const wanValue = hasWanMbps
    ? `${effectiveSnap.wan!.downloadMbps!.toFixed(0)} / ${effectiveSnap.wan!.uploadMbps!.toFixed(0)} Mbps`
    : typeof effectiveSnap.wan?.latencyMs === "number"
      ? `${effectiveSnap.wan.latencyMs.toFixed(1)} ms`
      : "--";
  const wanSub = hasWanMbps
    ? tr(
        `延迟 ${typeof effectiveSnap.wan?.latencyMs === "number" ? `${effectiveSnap.wan.latencyMs.toFixed(1)}ms` : "--"} · ${effectiveSnap.wan?.clients ?? "--"} 台活跃终端`,
        `Latency ${typeof effectiveSnap.wan?.latencyMs === "number" ? `${effectiveSnap.wan.latencyMs.toFixed(1)}ms` : "--"} · ${effectiveSnap.wan?.clients ?? "--"} active clients`,
      )
    : tr(
        `活跃终端 ${effectiveSnap.wan?.clients ?? "--"} 台 · ${effectiveSnap.wan?.source ?? "WAN Probe"}`,
        `${effectiveSnap.wan?.clients ?? "--"} active clients · ${effectiveSnap.wan?.source ?? "WAN Probe"}`,
      );

  let metricRailHtml = "";
  if (isComputeClusterMode) {
    const allHosts = Array.isArray(snap.nodes) && snap.nodes.length > 0 ? snap.nodes : (snap.pveHosts ?? []);
    const liveHosts = allHosts.filter((h) => h.ok);
    const activeHostsForSum = liveHosts.length > 0 ? liveHosts : allHosts;

    let totalCpuCores = 0;
    let usedCpuCores = 0;
    let totalMemMib = 0;
    let usedMemMib = 0;
    for (const h of activeHostsForSum) {
      const hostCores =
        typeof h.cpuCoresTotal === "number" && h.cpuCoresTotal > 0
          ? h.cpuCoresTotal
          : h.load1 > 0 && typeof h.cpuPct === "number" && h.cpuPct > 2
            ? Math.max(1, Math.round(h.load1 / (h.cpuPct / 100)))
            : 0;
      totalCpuCores += hostCores;
      const effCpuPct = typeof h.cpuUtilPct1m === "number" ? h.cpuUtilPct1m : h.cpuPct;
      if (hostCores > 0 && typeof effCpuPct === "number") {
        usedCpuCores += (hostCores * Math.min(100, Math.max(0, effCpuPct))) / 100;
      } else {
        usedCpuCores += Math.max(0, h.load1);
      }
      if (h.memTotalMib > 0) {
        totalMemMib += h.memTotalMib;
        usedMemMib += Math.max(0, h.memTotalMib - h.memAvailMib);
      }
    }
    const freeCpuCores = Math.max(0, Math.round(totalCpuCores - usedCpuCores));
    const freeMemGib = Math.max(0, (totalMemMib - usedMemMib) / 1024);
    const cpuPoolPct = totalCpuCores > 0 ? Math.round((usedCpuCores / totalCpuCores) * 100) : null;
    const memPoolPct = totalMemMib > 0 ? Math.round((usedMemMib / totalMemMib) * 100) : 0;
    const cpuValText =
      totalCpuCores > 0
        ? tr(`余 ~${freeCpuCores} / ${totalCpuCores} 核`, `~${freeCpuCores} / ${totalCpuCores} Cores Free`)
        : tr(`${nodesOk} / ${snap.localNodes.length} 节点`, `${nodesOk} / ${snap.localNodes.length} Nodes`);
    const cpuSubText =
      totalMemMib > 0
        ? tr(
            `内存余 ${freeMemGib.toFixed(0)} / ${(totalMemMib / 1024).toFixed(0)} GiB (已用 ${memPoolPct}%) · 在线 ${liveHosts.length}/${allHosts.length || snap.localNodes.length} 台`,
            `RAM ${freeMemGib.toFixed(0)} / ${(totalMemMib / 1024).toFixed(0)} GiB free (${memPoolPct}% used) · ${liveHosts.length}/${allHosts.length || snap.localNodes.length} hosts`,
          )
        : tr(`采集节点 ${snap.collectorHost} · ${fmtLocalTime(snap.collectedAt)}`, `Collector ${snap.collectorHost} · ${fmtLocalTime(snap.collectedAt)}`);

    let interactiveCardsTotal = 0;
    let interactiveCardsIdle = 0;
    let interactiveVramUsedMib = 0;
    let interactiveVramTotalMib = 0;
    let serviceCardsTotal = 0;
    let appleUnifiedCount = 0;
    let appleMemUsedMib = 0;
    let appleMemTotalMib = 0;
    for (const h of activeHostsForSum) {
      const isInferenceService = h.nodeMode === "inference_service";
      for (const g of h.gpus ?? []) {
        if (g.vendor === "apple") {
          appleUnifiedCount += 1;
          if (typeof g.vramUsedMib === "number" && typeof g.vramTotalMib === "number") {
            appleMemUsedMib += g.vramUsedMib;
            appleMemTotalMib += g.vramTotalMib;
          }
          continue;
        }
        if (isInferenceService || String(g.state || "") === "service" || String(g.state || "") === "resident_service") {
          serviceCardsTotal += 1;
          continue;
        }
        interactiveCardsTotal += 1;
        const util = typeof g.utilPct === "number" ? g.utilPct : 0;
        const vpct =
          typeof g.vramUsedMib === "number" && typeof g.vramTotalMib === "number" && g.vramTotalMib > 0
            ? (g.vramUsedMib / g.vramTotalMib) * 100
            : 0;
        const isFreeCard = g.state ? (String(g.state || "") === "free" || String(g.state || "") === "idle") : (util < 15 && vpct < 15);
        if (isFreeCard) interactiveCardsIdle += 1;
        if (typeof g.vramUsedMib === "number" && typeof g.vramTotalMib === "number") {
          interactiveVramUsedMib += g.vramUsedMib;
          interactiveVramTotalMib += g.vramTotalMib;
        }
      }
    }
    const interactiveFreeVramGib = Math.max(0, (interactiveVramTotalMib - interactiveVramUsedMib) / 1024);
    const vramPoolPct =
      interactiveVramTotalMib > 0 ? Math.round((interactiveVramUsedMib / interactiveVramTotalMib) * 100) : null;
    const aiValText =
      interactiveCardsTotal > 0
        ? tr(`空闲 ${interactiveCardsIdle} / ${interactiveCardsTotal} 训练卡`, `${interactiveCardsIdle} / ${interactiveCardsTotal} Free GPUs`)
        : serviceCardsTotal > 0
          ? tr(`常驻推理 ${serviceCardsTotal} 卡`, `${serviceCardsTotal} Service GPUs`)
          : appleUnifiedCount > 0
            ? tr(`统一内存 ${appleUnifiedCount} 台`, `${appleUnifiedCount} Unified Nodes`)
            : tr("0 张加速卡", "0 Accelerators");
    const aiBadgeClass =
      interactiveCardsTotal > 0
        ? interactiveCardsIdle > 0
          ? "badge-ok"
          : "badge-warn"
        : serviceCardsTotal > 0
          ? "inv-kind-service"
          : "badge-neutral";
    const aiBadgeText =
      vramPoolPct !== null
        ? tr(`训练显存 ${vramPoolPct}%`, `Train VRAM ${vramPoolPct}%`)
        : serviceCardsTotal > 0
          ? tr("公共推理", "Inference")
          : appleUnifiedCount > 0
            ? "Apple GPU"
            : tr("纯 CPU 节点", "CPU Only");
    const aiSubText =
      interactiveVramTotalMib > 0
        ? tr(
            `训练显存余 ${interactiveFreeVramGib.toFixed(0)} / ${(interactiveVramTotalMib / 1024).toFixed(0)} GiB${serviceCardsTotal > 0 ? ` · 另有 ${serviceCardsTotal} 卡公共推理常驻` : ""}`,
            `${interactiveFreeVramGib.toFixed(0)} / ${(interactiveVramTotalMib / 1024).toFixed(0)} GiB train VRAM free${serviceCardsTotal > 0 ? ` · +${serviceCardsTotal} service GPUs` : ""}`,
          )
        : appleMemTotalMib > 0
          ? tr(
              `统一内存已用 ${(appleMemUsedMib / 1024).toFixed(1)} / ${(appleMemTotalMib / 1024).toFixed(1)} GiB`,
              `Unified RAM ${(appleMemUsedMib / 1024).toFixed(1)} / ${(appleMemTotalMib / 1024).toFixed(1)} GiB`,
            )
          : tr("待接入 GPU / PPU / NPU 节点或当前为纯 CPU 负载", "Awaiting GPU / PPU / NPU nodes or running CPU-only workloads");

    const rawVols =
      Array.isArray(snap.storageVolumes) && snap.storageVolumes.length > 0
        ? snap.storageVolumes
        : activeHostsForSum.flatMap((h) => h.storageVolumes ?? []);
    const dedupVols = new Map<
      string,
      { usedGib: number; totalGib: number; shared: boolean; readOnly: boolean; isPool: boolean }
    >();
    rawVols.forEach((v, idx) => {
      if (!v || v.totalGib <= 0) return;
      const key = v.sharedKey ? `shared:${v.sharedKey}` : `local:${v.hostName ?? ""}:${v.id || idx}`;
      if (!dedupVols.has(key)) {
        dedupVols.set(key, {
          usedGib: v.usedGib,
          totalGib: v.totalGib,
          shared: Boolean(v.sharedKey),
          readOnly: Boolean(v.readOnly || v.poolRole === "cold_archive"),
          isPool: Boolean(v.sharedKey || (v.poolRole && v.poolRole !== "local_scratch")),
        });
      }
    });
    let usedStorageGib = 0;
    let totalStorageGib = 0;
    let writablePoolFreeGib = 0;
    let writablePoolCount = 0;
    let archivePoolCount = 0;
    for (const v of dedupVols.values()) {
      usedStorageGib += v.usedGib;
      totalStorageGib += v.totalGib;
      if (v.readOnly) {
        archivePoolCount += 1;
      } else if (v.isPool) {
        writablePoolCount += 1;
        writablePoolFreeGib += Math.max(0, v.totalGib - v.usedGib);
      }
    }
    const freeStorageGib = Math.max(0, totalStorageGib - usedStorageGib);
    const storagePoolPct =
      totalStorageGib > 0
        ? Math.round((usedStorageGib / totalStorageGib) * 100)
        : activeHostsForSum.length > 0
          ? Math.round(
              activeHostsForSum.reduce((acc, h) => acc + h.diskUsedPct, 0) / activeHostsForSum.length,
            )
          : 0;
    const storageValText =
      writablePoolCount > 0 && archivePoolCount > 0
        ? tr(`可写余 ${fmtStorageGib(writablePoolFreeGib)}`, `${fmtStorageGib(writablePoolFreeGib)} Writable Free`)
        : totalStorageGib > 0
          ? tr(`余 ${fmtStorageGib(freeStorageGib)}`, `${fmtStorageGib(freeStorageGib)} Free`)
          : tr(`根盘均占 ${storagePoolPct}%`, `Avg Root ${storagePoolPct}%`);
    const storageSubText =
      writablePoolCount > 0 && archivePoolCount > 0
        ? tr(
            `总池已用 ${fmtStorageGib(usedStorageGib)} / ${fmtStorageGib(totalStorageGib)}（含 ${archivePoolCount} 个只读冷归档池）`,
            `Total ${fmtStorageGib(usedStorageGib)} / ${fmtStorageGib(totalStorageGib)} (incl. ${archivePoolCount} read-only archive)`,
          )
        : dedupVols.size > 0
          ? tr(
              `已用 ${fmtStorageGib(usedStorageGib)} / ${fmtStorageGib(totalStorageGib)}（共 ${dedupVols.size} 卷已去重）`,
              `Used ${fmtStorageGib(usedStorageGib)} / ${fmtStorageGib(totalStorageGib)} (${dedupVols.size} deduped vols)`,
            )
          : tr(`异机备份 ${backupsOk}/${snap.backups.length} 项正常`, `Offsite backups ${backupsOk}/${snap.backups.length} healthy`);

    const users = snap.userResources ?? [];
    const activeComputeUsers = users.filter(
      (u) => u.aiCardCount > 0 || u.aiVramUsedGib > 0 || u.cpuCoresUsed >= 0.1,
    );
    const topComputeUser = [...users].sort(
      (a, b) => b.aiVramUsedGib - a.aiVramUsedGib || b.cpuCoresUsed - a.cpuCoresUsed,
    )[0];
    const topStorageUser = [...users]
      .filter((u) => (u.storageUsedGib ?? 0) > 0)
      .sort((a, b) => (b.storageUsedGib ?? 0) - (a.storageUsedGib ?? 0))[0];
    const userValText =
      users.length > 0
        ? tr(`${activeComputeUsers.length} 人在跑 · ${users.length} 人在册`, `${activeComputeUsers.length} active · ${users.length} tracked`)
        : tr("待上报用户台账", "Awaiting user ledger");
    const userSubBits = [
      topComputeUser && (topComputeUser.aiVramUsedGib > 0 || topComputeUser.cpuCoresUsed >= 0.1)
        ? tr(
            `最高算力: ${localizeDynamicText(topComputeUser.user)}`,
            `Top compute: ${localizeDynamicText(topComputeUser.user)}`,
          )
        : null,
      topStorageUser
        ? tr(
            `最高存储: ${localizeDynamicText(topStorageUser.user)} (${fmtStorageGib(topStorageUser.storageUsedGib!)})`,
            `Top storage: ${localizeDynamicText(topStorageUser.user)} (${fmtStorageGib(topStorageUser.storageUsedGib!)})`,
          )
        : null,
    ].filter(Boolean);

    metricRailHtml = `
      <section class="home-metric-rail" aria-label="${esc(tr("计算集群三大资源空闲余量与活跃成员", "Cluster Available Capacity & Active Users"))}">
        <div class="rail-cell">
          <div class="rail-head">
            <span>${esc(tr("AI 训练与推理总池", "AI Training & Inference Pool"))}</span>
            <span class="badge ${aiBadgeClass}">${esc(aiBadgeText)}</span>
          </div>
          <div class="rail-val tabular">${esc(aiValText)}</div>
          <div class="rail-sub">${esc(aiSubText)}</div>
        </div>
        <div class="rail-cell">
          <div class="rail-head">
            <span>${esc(tr("CPU 与大内存总池", "CPU & High-Memory Pool"))}</span>
            <span class="badge ${cpuPoolPct !== null && cpuPoolPct >= 88 ? "badge-warn" : "badge-ok"}">${esc(cpuPoolPct !== null ? `CPU ${cpuPoolPct}%` : tr("在线", "Online"))}</span>
          </div>
          <div class="rail-val tabular">${esc(cpuValText)}</div>
          <div class="rail-sub">${esc(cpuSubText)}</div>
        </div>
        <div class="rail-cell">
          <div class="rail-head">
            <span>${esc(tr("共享与归档存储总池", "Shared & Archive Storage Pool"))}</span>
            <span class="badge ${storagePoolPct >= 88 ? "badge-warn" : "badge-ok"}">${esc(tr(`总占 ${storagePoolPct}%`, `Used ${storagePoolPct}%`))}</span>
          </div>
          <div class="rail-val tabular">${esc(storageValText)}</div>
          <div class="rail-sub">${esc(storageSubText)}</div>
        </div>
        <div class="rail-cell">
          <div class="rail-head">
            <span>${esc(tr("活跃成员与存储归因", "Active Members & Attribution"))}</span>
            <span class="badge ${users.length > 0 ? "badge-ok" : "badge-neutral"}">${esc(users.length > 0 ? tr("用户级归因", "Attributed") : tr("待采集", "Pending"))}</span>
          </div>
          <div class="rail-val tabular">${esc(userValText)}</div>
          <div class="rail-sub">${esc(userSubBits.join(" · ") || tr("按账号汇总 GPU / CPU / 存储目录", "Aggregates GPU, CPU, and volume usage per user"))}</div>
        </div>
      </section>
    `;
  } else {
    metricRailHtml = `
      <section class="home-metric-rail" aria-label="${esc(tr("关键运行指标", "Key Infrastructure Metrics"))}">
        <div class="rail-cell">
          <div class="rail-head">
            <span>${esc(primaryHomeLabel)} ${esc(tr("WAN 出口", "WAN Uplink"))}</span>
            <span class="badge ${typeof snap.wan?.latencyMs === "number" ? "badge-ok" : "badge-neutral"}">${esc(snap.wan?.source ?? "WAN")}</span>
          </div>
          <div class="rail-val tabular">${esc(wanValue)}</div>
          <div class="rail-sub">${esc(wanSub)}</div>
        </div>
        <div class="rail-cell">
          <div class="rail-head">
            <span>${esc(tr("自有站点与网络", "Owned Sites & Network"))}</span>
            <span class="badge ${ownedOnlineSites === ownedSites.length ? "badge-ok" : "badge-warn"}">${ownedOnlineSites}/${ownedSites.length} ${esc(tr("在线", "Online"))}</span>
          </div>
          <div class="rail-val tabular">${esc(tr(`${ownedOnlineDevs} / ${ownedTotalDevs} 台设备`, `${ownedOnlineDevs} / ${ownedTotalDevs} Devices`))}</div>
          <div class="rail-sub">${esc(ownedSiteNames || primaryHomeLabel)}</div>
        </div>
        <div class="rail-cell">
          <div class="rail-head">
            <span>${esc(tr("核心算力与存储", "Core Compute & Storage"))}</span>
            <span class="badge ${nodesOk === effectiveSnap.localNodes.length ? "badge-ok" : "badge-bad"}">${nodesOk}/${effectiveSnap.localNodes.length} ${esc(tr("健康", "Healthy"))}</span>
          </div>
          <div class="rail-val tabular">${esc(tr(`${nodesOk} / ${effectiveSnap.localNodes.length} 节点`, `${nodesOk} / ${effectiveSnap.localNodes.length} Nodes`))}</div>
          <div class="rail-sub">
            ${
              failingNode
                ? `<button type="button" class="btn-inline-link" data-jump-tab="home" data-jump-node="${esc(failingNode.id)}">${esc(tr(`定位异常：${localizeDynamicText(failingNode.name)} →`, `Locate fault: ${localizeDynamicText(failingNode.name)} →`))}</button>`
                : nodesSleeping > 0
                  ? esc(tr(`含 ${nodesSleeping} 台正常休眠 · ${effectiveSnap.collectorHost}`, `Incl. ${nodesSleeping} sleeping · ${effectiveSnap.collectorHost}`))
                  : esc(tr(`采集节点 ${effectiveSnap.collectorHost} · ${fmtLocalTime(effectiveSnap.collectedAt)}`, `Collector ${effectiveSnap.collectorHost} · ${fmtLocalTime(effectiveSnap.collectedAt)}`))
            }
          </div>
        </div>
        <div class="rail-cell">
          <div class="rail-head">
            <span>${esc(tr("异机冷热备份", "Offsite Backups"))}</span>
            <span class="badge ${backupsOk === snap.backups.length ? "badge-ok" : "badge-warn"}">${backupsOk}/${snap.backups.length} ${esc(tr("就绪", "Ready"))}</span>
          </div>
          <div class="rail-val tabular">${esc(latestBackup && typeof latestBackup.ageHours === "number" ? tr(`${latestBackup.ageHours.toFixed(1)} 小时前`, `${latestBackup.ageHours.toFixed(1)}h ago`) : tr(`${backupsOk}/${snap.backups.length} 项`, `${backupsOk}/${snap.backups.length} items`))}</div>
          <div class="rail-sub">${esc(latestBackup ? latestBackup.name : tr("等待首轮快照", "Awaiting initial snapshot"))}</div>
        </div>
      </section>
    `;
  }

  const homeSite =
    snap.sites.find((s) => !s.managedFriend && s.name.toLowerCase().includes("home")) ??
    snap.sites.find((s) => !s.managedFriend);
  const otherSites = snap.sites.filter((s) => s !== homeSite);
  const defaultTabs: Array<{ id: string; label: string; titleAttr: string; state: HealthState; friend?: boolean; count?: string }> = [
    {
      id: "home",
      label: localizeDynamicText(resolved.resolveSiteDisplayName(homeSite?.name ?? "home")),
      titleAttr: localizeDynamicText(homeSite?.name ?? "Primary Home"),
      state: homeSite ? (homeSite.connected ? homeSite.state : "outage") : hi.overallState,
      count: homeSite ? `${homeSite.deviceOnline}/${homeSite.deviceTotal}` : undefined,
    },
    ...(snap.sites.length > 1
      ? [
          {
            id: "multi-site",
            label: tr("多站点全景", "Multi-Site Overview"),
            titleAttr: tr("多站点全景", "Multi-Site Overview"),
            state: combineWorstState(ownedSites.map((s) => (s.connected ? s.state : "outage"))),
            count: tr(`${ownedSites.length} 站`, `${ownedSites.length} sites`),
          },
        ]
      : []),
    ...otherSites.map((s) => ({
      id: `site:${s.id}`,
      label: localizeDynamicText(resolved.resolveSiteDisplayName(s.name)),
      titleAttr: localizeDynamicText(s.name),
      state: s.managedFriend ? ("unknown" as HealthState) : s.connected ? s.state : ("outage" as HealthState),
      friend: Boolean(s.managedFriend),
      count: `${s.deviceOnline}/${s.deviceTotal}`,
    })),
  ];

  const tabs = applyTabOrder(defaultTabs, state.tabOrder);
  const currentOrderedIds = tabs.map((t) => t.id);

  if (!tabs.some((t) => t.id === state.activeTab)) {
    state.activeTab = tabs[0]?.id ?? "home";
  }

  const effectiveOrientation = resolveEffectiveOrientation(state);
  let graph: TopoGraph;
  if (state.activeTab === "multi-site") {
    graph = buildMultiSiteTopologyGraph(snap);
  } else if (state.activeTab.startsWith("site:")) {
    const targetId = state.activeTab.slice(5);
    const targetSite = snap.sites.find((s) => s.id === targetId);
    graph = targetSite
      ? buildSingleSiteTopologyGraph(targetSite, {
          orientation: effectiveOrientation,
          topologyConfig: snap.topologyConfig,
        })
      : buildHomeTopologyGraph(snap, {
          expandedGroups: state.expandedGroups,
          orientation: effectiveOrientation,
        });
  } else {
    graph = buildHomeTopologyGraph(snap, {
      expandedGroups: state.expandedGroups,
      orientation: effectiveOrientation,
    });
  }

  const validNodeIds = new Set(graph.nodes.map((n) => n.id));
  if (!state.selectedNodeId || !validNodeIds.has(state.selectedNodeId)) {
    const prevSelected = state.selectedNodeId;
    if (prevSelected && state.expandedGroups.has(prevSelected)) {
      const firstExpandedChild = graph.nodes.find((n) => n.expandGroupId === prevSelected);
      state.selectedNodeId = firstExpandedChild?.id ?? graph.defaultSelectedId;
    } else if (prevSelected && prevSelected.startsWith("ap:")) {
      const fallbackGroup = graph.nodes.find((n) => n.expandGroupId);
      state.selectedNodeId = fallbackGroup?.id ?? graph.defaultSelectedId;
    } else {
      state.selectedNodeId = graph.defaultSelectedId;
    }
  }
  const effectiveSelectedId = state.inspectorOpen ? state.selectedNodeId : null;
  const selectedNode = graph.nodes.find((n) => n.id === state.selectedNodeId);

  const tabButtonsHtml = tabs
    .map((t, idx) => {
      const selected = t.id === state.activeTab;
      const moveBtnsHtml = state.tabReorderMode
        ? `
          <button type="button" class="topo-tab-move-btn" data-move-tab="${esc(t.id)}" data-move-dir="-1" aria-label="${esc(tr(`左移 ${t.label}`, `Move ${t.label} left`))}" ${idx === 0 ? "disabled" : ""}>←</button>
          <button type="button" class="topo-tab-move-btn" data-move-tab="${esc(t.id)}" data-move-dir="1" aria-label="${esc(tr(`右移 ${t.label}`, `Move ${t.label} right`))}" ${idx === tabs.length - 1 ? "disabled" : ""}>→</button>
        `
        : "";
      return `
        <div class="topo-tab-item" draggable="true" data-tab-item="${esc(t.id)}">
          <button type="button" class="topo-tab" role="tab" data-topo-tab="${esc(t.id)}" title="${esc(t.titleAttr)}" aria-selected="${selected ? "true" : "false"}" tabindex="${selected ? "0" : "-1"}">
            <span class="status-dot status-${esc(t.friend ? "unknown" : t.state)}"></span>
            <span>${esc(t.label)}</span>
            ${t.count ? `<span class="topo-tab-count tabular">${esc(t.count)}</span>` : ""}
          </button>
          ${moveBtnsHtml}
        </div>`;
    })
    .join("");
  const tabReorderControlsHtml =
    tabs.length > 1
      ? `
    <button type="button" id="topo-tab-reorder-btn" class="btn btn-sm topo-tab-reorder-btn ${state.tabReorderMode ? "btn-toggle-active" : ""}" title="${esc(tr("拖拽页签或点击箭头调整顺序", "Drag tabs or use arrows to reorder"))}">${esc(state.tabReorderMode ? tr("完成", "Done") : tr("页签排序", "Reorder Tabs"))}</button>
    ${state.tabReorderMode && state.tabOrder.length > 0 ? `<button type="button" id="topo-tab-order-reset" class="btn btn-sm topo-tab-reorder-btn">${esc(tr("恢复默认", "Reset"))}</button>` : ""}
  `
      : "";

  const apGroup2703Id = resolved.home.apGroups.wired2703.id;
  const apGroup2603Id = resolved.home.apGroups.wired2603.id;
  const allApsExpanded = state.expandedGroups.has(apGroup2703Id) && state.expandedGroups.has(apGroup2603Id);
  const expandableApCount = state.activeTab === "home" ? countExpandableHomeAps(snap) : 0;
  const expandApsBtnHtml =
    expandableApCount > 0
      ? `<button type="button" id="toggle-expand-aps-btn" class="btn btn-sm ${allApsExpanded || state.expandedGroups.size > 0 ? "btn-toggle-active" : ""}" aria-pressed="${allApsExpanded ? "true" : "false"}">${esc(allApsExpanded ? tr("折叠全部 AP", "Collapse All APs") : tr(`展开全部 AP (${expandableApCount})`, `Expand All APs (${expandableApCount})`))}</button>`
      : "";

  const orientationToggleHtml =
    state.activeTab !== "multi-site"
      ? `<button type="button" id="topo-orientation-btn" class="btn btn-sm ${effectiveOrientation === "vertical" ? "btn-toggle-active" : ""}" title="${esc(tr("切换纵向分层与横向全景布局", "Toggle vertical layered vs. horizontal tree layout"))}">${esc(effectiveOrientation === "vertical" ? tr("纵向分层", "Vertical") : tr("横向全景", "Horizontal"))}</button>`
      : "";

  const inspectorToggleBtnHtml = `<button type="button" id="topo-inspector-toggle-btn" class="btn btn-sm ${state.inspectorOpen ? "btn-toggle-active" : ""}" aria-expanded="${state.inspectorOpen ? "true" : "false"}">${esc(state.inspectorOpen ? tr("收起详情", "Hide Details") : tr("节点详情", "Node Details"))}</button>`;
  const fullscreenBtnHtml = `<button type="button" id="topo-fullscreen-btn" class="btn btn-sm ${state.fullscreen ? "btn-toggle-active" : ""}" aria-pressed="${state.fullscreen ? "true" : "false"}">${esc(state.fullscreen ? tr("退出全屏", "Exit Fullscreen") : tr("全屏视图", "Fullscreen"))}</button>`;

  const frameTitle = graph.frameTitle ?? `SYSTEM TOPOLOGY · ${graph.title}`;
  const workspaceClasses = [
    "section-card",
    "topo-workspace",
    "blueprint-frame",
    "is-drawer-layout",
    state.inspectorOpen ? "has-drawer-open" : "",
    state.fullscreen ? "is-fullscreen" : "",
  ]
    .filter(Boolean)
    .join(" ");

  const topologySectionHtml = `
    <section class="${workspaceClasses}" aria-label="${esc(tr("网络与设备拓扑图", "Network & Device Topology"))}">
      ${renderBlueprintFrameHeader(frameTitle, fullscreenBtnHtml)}
      <div class="topo-toolbar">
        <div class="topo-tablist-wrap">
          <div class="topo-tablist" role="tablist" aria-label="${esc(tr("站点拓扑视图", "Site Topology Views"))}">${tabButtonsHtml}</div>
          ${tabReorderControlsHtml}
        </div>
        <div class="topo-controls-right">
          ${orientationToggleHtml}
          ${expandApsBtnHtml}
          <div class="topo-zoom-group" role="group" aria-label="${esc(tr("画布缩放控制", "Canvas zoom controls"))}">
            <button type="button" class="btn btn-sm ${state.zoom === "fit" ? "btn-toggle-active" : ""}" id="topo-zoom-fit" title="${esc(tr("适配当前容器宽度（保留字体可读下限）", "Fit to container width"))}">${esc(tr("适配画布", "Fit"))}</button>
            <button type="button" class="btn btn-sm" id="topo-zoom-out" aria-label="${esc(tr("缩小拓扑", "Zoom out"))}">−</button>
            <button type="button" class="btn btn-sm tabular" id="topo-zoom-reset" title="${esc(tr("100% 原始清晰尺寸", "100% original scale"))}">${state.zoom === "fit" ? "1:1" : `${Math.round(state.zoom * 100)}%`}</button>
            <button type="button" class="btn btn-sm" id="topo-zoom-in" aria-label="${esc(tr("放大拓扑", "Zoom in"))}">+</button>
          </div>
          ${inspectorToggleBtnHtml}
        </div>
      </div>

      <div class="topo-split">
        <div class="topo-canvas-pane">
          <div class="topo-canvas-bar">
            <div>
              <strong>${esc(graph.title)}</strong>
              <span class="topo-canvas-sub">${esc(graph.subtitle)}</span>
            </div>
            <div class="topo-legend" aria-hidden="true">
              <span class="legend-item"><i class="legend-line"></i>${esc(tr("实线 有线/主链", "Solid: Wired / Primary"))}</span>
              <span class="legend-item"><i class="legend-line legend-line-dash"></i>${esc(tr("虚线 Mesh/备线", "Dashed: Mesh / Backup"))}</span>
            </div>
          </div>
          <div class="topo-canvas-scroll" id="topo-canvas-scroll" data-tab="${esc(state.activeTab)}" tabindex="0">
            ${renderTopologySvg(graph, effectiveSelectedId, state.zoom)}
          </div>
        </div>
        ${state.inspectorOpen ? renderInspectorPanel(selectedNode, graph, { showCloseBtn: true, drawerMode: true }) : ""}
      </div>

      <div class="blueprint-caption">
        <span>${esc(graph.caption ?? graph.subtitle)}</span>
        <span class="mono">${esc(
          typeof window !== "undefined" &&
            typeof window.matchMedia === "function" &&
            window.matchMedia("(pointer: coarse)").matches
            ? tr("点按节点查看详情 · 单指拖拽平移 · 顶部按钮缩放", "Tap node to inspect · Drag to pan · Toolbar zoom")
            : tr("点击节点打开详情抽屉 · 拖拽平移 · Ctrl/⌘+滚轮缩放", "Click node to inspect · Drag to pan · Ctrl/⌘+Scroll to zoom"),
        )}</span>
      </div>
    </section>
  `;

  const servicesStripHtml = renderClusterServicesStrip(effectiveSnap, { isSharedCompute: Boolean(shared) });
  const coordinationHtml = renderClusterCoordinationSection(effectiveSnap, {
    isSharedCompute: Boolean(shared),
    hostFilter: state.coordHostFilter ?? "all",
  });
  const storagePoolsHtml = renderStoragePoolsSection(effectiveSnap, { isSharedCompute: Boolean(shared) });
  const userResourcesHtml = renderUserResourcesSection(effectiveSnap, state, { isSharedCompute: Boolean(shared) });
  const opsSplitHtml = renderOpsSplitSection(hi, effectiveSnap, data.generatedAt, buildDateSeriesFn);

  const secondaryDeviceCount = effectiveSnap.localNodes.length;
  const computeSecondaryFoldHtml = `
    <details class="section-card compute-secondary-fold" id="compute-topo-inventory-fold" ${prevSecondaryOpen ? "open" : ""}>
      <summary>
        <span>${esc(tr(`网络拓扑图与分类设备台账（低频巡检折叠区 · ${secondaryDeviceCount} 台设备）`, `Network Topology & Device Inventory (Collapsible · ${secondaryDeviceCount} devices)`))}</span>
        <span class="badge badge-neutral">${esc(tr("点击展开 / 收起", "Expand / Collapse"))}</span>
      </summary>
      <div class="compute-secondary-fold-body">
        ${topologySectionHtml}
        ${renderInventorySection(effectiveSnap, state)}
      </div>
    </details>
  `;
  const computeBackupsHtml = effectiveSnap.backups.length > 0 ? renderBackupsSection(effectiveSnap) : "";

  root.innerHTML = isComputeClusterMode
    ? [
        headerHtml,
        noticeHtml,
        state.showTenantAccess ? renderTenantAccessPanel(hi, state) : "",
        metricRailHtml,
        servicesStripHtml,
        coordinationHtml,
        storagePoolsHtml,
        userResourcesHtml,
        opsSplitHtml,
        computeSecondaryFoldHtml,
        computeBackupsHtml,
      ].join("")
    : [
        headerHtml,
        noticeHtml,
        state.showTenantAccess ? renderTenantAccessPanel(hi, state) : "",
        metricRailHtml,
        topologySectionHtml,
        userResourcesHtml,
        renderInventorySection(effectiveSnap, state),
        renderBackupsSection(effectiveSnap),
        opsSplitHtml,
      ].join("");

  if (prevScroll) {
    const nextCanvas = document.getElementById("topo-canvas-scroll");
    if (nextCanvas) {
      nextCanvas.scrollLeft = prevScroll.left;
      nextCanvas.scrollTop = prevScroll.top;
    }
  }

  bindCommonTenantActions(root, state, callbacks);

  root.querySelectorAll<HTMLButtonElement>("[data-topo-tab]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const tabId = btn.dataset.topoTab!;
      if (tabId !== state.activeTab) {
        state.activeTab = tabId;
        state.selectedNodeId = null;
        resetTopologyCanvasPan("home-infra-canvas");
        callbacks.onStateChange();
      }
    });

    btn.addEventListener("keydown", (e) => {
      const allTabs = [...root.querySelectorAll<HTMLButtonElement>("[data-topo-tab]")];
      const idx = allTabs.indexOf(btn);
      if (idx < 0) return;
      let nextIdx = -1;
      if (e.key === "ArrowRight") nextIdx = (idx + 1) % allTabs.length;
      else if (e.key === "ArrowLeft") nextIdx = (idx - 1 + allTabs.length) % allTabs.length;
      else if (e.key === "Home") nextIdx = 0;
      else if (e.key === "End") nextIdx = allTabs.length - 1;
      if (nextIdx >= 0) {
        e.preventDefault();
        const nextBtn = allTabs[nextIdx]!;
        state.activeTab = nextBtn.dataset.topoTab!;
        state.selectedNodeId = null;
        callbacks.onStateChange();
        const refocused = root.querySelector<HTMLButtonElement>(`[data-topo-tab="${CSS.escape(state.activeTab)}"]`);
        refocused?.focus();
      }
    });
  });

  document.getElementById("topo-tab-reorder-btn")?.addEventListener("click", () => {
    state.tabReorderMode = !state.tabReorderMode;
    callbacks.onStateChange();
  });

  document.getElementById("topo-tab-order-reset")?.addEventListener("click", () => {
    state.tabOrder = [];
    persistTabOrder([]);
    callbacks.onStateChange();
  });

  const moveTabInOrder = (tabId: string, dir: number) => {
    const order = [...currentOrderedIds];
    const fromIdx = order.indexOf(tabId);
    const toIdx = fromIdx + dir;
    if (fromIdx < 0 || toIdx < 0 || toIdx >= order.length) return;
    const [movedItem] = order.splice(fromIdx, 1);
    order.splice(toIdx, 0, movedItem!);
    state.tabOrder = order;
    persistTabOrder(order);
    callbacks.onStateChange();
  };

  root.querySelectorAll<HTMLButtonElement>("[data-move-tab]").forEach((btn) => {
    btn.addEventListener("click", (e) => {
      e.stopPropagation();
      const tabId = btn.dataset.moveTab;
      const dir = Number(btn.dataset.moveDir);
      if (tabId && (dir === -1 || dir === 1)) {
        moveTabInOrder(tabId, dir);
      }
    });
  });

  let dragSrcTabId: string | null = null;
  root.querySelectorAll<HTMLElement>("[data-tab-item]").forEach((itemEl) => {
    itemEl.addEventListener("dragstart", (e) => {
      dragSrcTabId = itemEl.dataset.tabItem ?? null;
      itemEl.classList.add("is-dragging");
      if (e.dataTransfer && dragSrcTabId) {
        e.dataTransfer.effectAllowed = "move";
        e.dataTransfer.setData("text/plain", dragSrcTabId);
      }
    });
    itemEl.addEventListener("dragover", (e) => {
      if (!dragSrcTabId || dragSrcTabId === itemEl.dataset.tabItem) return;
      e.preventDefault();
      if (e.dataTransfer) e.dataTransfer.dropEffect = "move";
      itemEl.classList.add("is-drag-over");
    });
    itemEl.addEventListener("dragleave", () => {
      itemEl.classList.remove("is-drag-over");
    });
    itemEl.addEventListener("drop", (e) => {
      e.preventDefault();
      itemEl.classList.remove("is-drag-over");
      const targetTabId = itemEl.dataset.tabItem;
      const srcId = dragSrcTabId || e.dataTransfer?.getData("text/plain") || null;
      if (!srcId || !targetTabId || srcId === targetTabId) return;
      const order = [...currentOrderedIds];
      const fromIdx = order.indexOf(srcId);
      const toIdx = order.indexOf(targetTabId);
      if (fromIdx < 0 || toIdx < 0) return;
      const [movedItem] = order.splice(fromIdx, 1);
      order.splice(toIdx, 0, movedItem!);
      state.tabOrder = order;
      persistTabOrder(order);
      callbacks.onStateChange();
    });
    itemEl.addEventListener("dragend", () => {
      dragSrcTabId = null;
      root.querySelectorAll<HTMLElement>("[data-tab-item]").forEach((el) => {
        el.classList.remove("is-dragging", "is-drag-over");
      });
    });
  });

  document.getElementById("topo-orientation-btn")?.addEventListener("click", () => {
    state.layoutMode = effectiveOrientation === "vertical" ? "horizontal" : "vertical";
    resetTopologyCanvasPan("home-infra-canvas");
    callbacks.onStateChange();
  });

  document.getElementById("toggle-expand-aps-btn")?.addEventListener("click", () => {
    if (allApsExpanded) {
      state.expandedGroups.delete(apGroup2703Id);
      state.expandedGroups.delete(apGroup2603Id);
    } else {
      state.expandedGroups.add(apGroup2703Id);
      state.expandedGroups.add(apGroup2603Id);
    }
    callbacks.onStateChange();
  });

  document.getElementById("topo-inspector-toggle-btn")?.addEventListener("click", () => {
    state.inspectorOpen = !state.inspectorOpen;
    callbacks.onStateChange();
  });

  document.getElementById("topo-fullscreen-btn")?.addEventListener("click", () => {
    state.fullscreen = !state.fullscreen;
    callbacks.onStateChange();
  });

  root.querySelector<HTMLButtonElement>("[data-inspector-close]")?.addEventListener("click", () => {
    state.inspectorOpen = false;
    callbacks.onStateChange();
  });

  root.querySelectorAll<HTMLButtonElement>("[data-toggle-ap-group]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const gid = btn.dataset.toggleApGroup;
      if (!gid) return;
      if (state.expandedGroups.has(gid)) state.expandedGroups.delete(gid);
      else state.expandedGroups.add(gid);
      callbacks.onStateChange();
    });
  });

  const adjustZoom = (delta: number) => {
    const base = state.zoom === "fit" ? 1 : state.zoom;
    state.zoom = Math.max(0.7, Math.min(1.6, Math.round((base + delta) * 100) / 100));
    callbacks.onStateChange();
  };

  document.getElementById("topo-zoom-fit")?.addEventListener("click", () => {
    state.zoom = "fit";
    resetTopologyCanvasPan("home-infra-canvas");
    callbacks.onStateChange();
  });
  document.getElementById("topo-zoom-out")?.addEventListener("click", () => adjustZoom(-0.15));
  document.getElementById("topo-zoom-reset")?.addEventListener("click", () => {
    state.zoom = 1;
    resetTopologyCanvasPan("home-infra-canvas");
    callbacks.onStateChange();
  });
  document.getElementById("topo-zoom-in")?.addEventListener("click", () => adjustZoom(0.15));

  const focusNode = (nodeId: string) => {
    state.selectedNodeId = nodeId;
    state.inspectorOpen = true;
    callbacks.onStateChange();
    const refocus = root.querySelector<Element>(`[data-topo-node="${CSS.escape(nodeId)}"]`);
    if (refocus instanceof SVGElement || refocus instanceof HTMLElement) {
      refocus.focus({ preventScroll: true });
    }
  };

  bindTopologyCanvasInteractions(document.getElementById("topo-canvas-scroll"), {
    scopeKey: "home-infra-canvas",
    selectedNodeId: effectiveSelectedId,
    onSelectNode: focusNode,
    onClearSelection: () => {
      if (state.inspectorOpen) {
        state.inspectorOpen = false;
        callbacks.onStateChange();
      }
    },
    onWheelZoom: adjustZoom,
    onEscape: () => {
      if (state.fullscreen) {
        state.fullscreen = false;
        callbacks.onStateChange();
      } else if (state.inspectorOpen) {
        state.inspectorOpen = false;
        callbacks.onStateChange();
      }
    },
  });

  root.querySelectorAll<HTMLElement>("[data-jump-tab]").forEach((el) => {
    const activate = () => {
      const tab = el.dataset.jumpTab!;
      const node = el.dataset.jumpNode ?? null;
      const preFold = root.querySelector<HTMLDetailsElement>("#compute-topo-inventory-fold");
      if (preFold) preFold.open = true;
      state.computeFoldOpen = true;
      try {
        window.localStorage.setItem("opl_status_compute_fold_open_v1", "1");
      } catch {
        // Ignore storage errors
      }
      state.activeTab = tab;
      state.selectedNodeId = node;
      state.inspectorOpen = true;
      callbacks.onStateChange();
      const postFold = root.querySelector<HTMLDetailsElement>("#compute-topo-inventory-fold");
      if (postFold) postFold.open = true;
      root.querySelector(".topo-workspace")?.scrollIntoView({ behavior: "smooth", block: "nearest" });
    };
    el.addEventListener("click", activate);
    if (el.tagName === "TR" || el.getAttribute("role") === "button") {
      el.addEventListener("keydown", (e) => {
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault();
          activate();
        }
      });
    }
  });

  const secondaryFoldEl = root.querySelector<HTMLDetailsElement>("#compute-topo-inventory-fold");
  secondaryFoldEl?.addEventListener("toggle", () => {
    state.computeFoldOpen = secondaryFoldEl.open;
    try {
      window.localStorage.setItem("opl_status_compute_fold_open_v1", secondaryFoldEl.open ? "1" : "0");
    } catch {
      // Ignore storage errors
    }
  });

  root.querySelectorAll<HTMLButtonElement>("[data-coord-host-filter]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const next = (btn.dataset.coordHostFilter as "all" | "idle_gpu" | "attention") || "all";
      if (next !== (state.coordHostFilter ?? "all")) {
        state.coordHostFilter = next;
        callbacks.onStateChange();
      }
    });
  });

  root.querySelectorAll<HTMLButtonElement>("[data-fleet-filter]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const next = (btn.dataset.fleetFilter as FleetHostFilter) || "all";
      if (next !== (state.fleetHostFilter ?? "all")) {
        state.fleetHostFilter = next;
        callbacks.onStateChange();
      }
    });
  });

  root.querySelectorAll<HTMLButtonElement>("[data-domain-filter]").forEach((btn) => {
    btn.addEventListener("click", () => {
      state.domainFilter = btn.dataset.domainFilter as InventoryDomainFilter;
      callbacks.onStateChange();
    });
  });

  root.querySelectorAll<HTMLButtonElement>("[data-user-sort]").forEach((btn) => {
    btn.addEventListener("click", () => {
      state.userSortBy = btn.dataset.userSort as UserResourceSortBy;
      callbacks.onStateChange();
    });
  });

  root.querySelector<HTMLButtonElement>("[data-toggle-all-users]")?.addEventListener("click", () => {
    state.showAllUsers = !state.showAllUsers;
    callbacks.onStateChange();
  });

  document.getElementById("toggle-friend-devices")?.addEventListener("change", (ev) => {
    state.showFriendDevices = Boolean((ev.currentTarget as HTMLInputElement).checked);
    callbacks.onStateChange();
  });
}
