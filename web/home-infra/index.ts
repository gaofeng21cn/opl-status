import type { HealthState, HomeInfraView } from "../../src/types.ts";
import {
  bindTopologyCanvasInteractions,
  renderBlueprintFrameHeader,
  resetTopologyCanvasPan,
} from "../shared/blueprint-topology.ts";
import { badgeClassForState, esc, fmtLocalTime, infraStateLabel } from "../shared/format.ts";
import {
  buildHomeTopologyGraph,
  buildMultiSiteTopologyGraph,
  buildSingleSiteTopologyGraph,
  countExpandableHomeAps,
} from "./graph-builder.ts";
import { combineWorstState } from "./layout.ts";
import {
  fmtStorageGib,
  renderBackupsSection,
  renderClusterCoordinationSection,
  renderInspectorPanel,
  renderInventorySection,
  renderOpsSplitSection,
  renderTenantAccessPanel,
  renderUserResourcesSection,
  visibilityModeLabelZh,
} from "./panels.ts";
import { renderTopologySvg } from "./svg-renderer.ts";
import { resolveEffectiveTopology } from "./topology-config.ts";
import type {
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
    createBtn.textContent = "生成中…";
    try {
      await callbacks.onCreateToken(label, ["home_infra", "autocast"]);
    } finally {
      createBtn.disabled = false;
      createBtn.textContent = "生成令牌与安装命令";
    }
  });

  const demoBtn = root.querySelector<HTMLButtonElement>("#load-demo-snapshot-btn");
  demoBtn?.addEventListener("click", async () => {
    if (!callbacks.onLoadDemoSnapshot) return;
    demoBtn.disabled = true;
    demoBtn.textContent = "生成预览中…";
    try {
      await callbacks.onLoadDemoSnapshot();
    } finally {
      demoBtn.disabled = false;
      demoBtn.textContent = "一键预览示例拓扑";
    }
  });

  const clearDemoBtn = root.querySelector<HTMLButtonElement>("#clear-demo-snapshot-btn");
  clearDemoBtn?.addEventListener("click", async () => {
    if (!callbacks.onClearDemoSnapshot) return;
    clearDemoBtn.disabled = true;
    clearDemoBtn.textContent = "清除中…";
    try {
      await callbacks.onClearDemoSnapshot();
    } finally {
      clearDemoBtn.disabled = false;
      clearDemoBtn.textContent = "清除示例恢复空白";
    }
  });

  const saveCloudBtn = root.querySelector<HTMLButtonElement>("#save-cloud-targets-btn");
  saveCloudBtn?.addEventListener("click", async () => {
    if (!callbacks.onSaveCloudTargets) return;
    const siteInput = root.querySelector<HTMLInputElement>("#cloud-targets-site-name");
    const listArea = root.querySelector<HTMLTextAreaElement>("#cloud-targets-textarea");
    saveCloudBtn.disabled = true;
    saveCloudBtn.textContent = "保存并探测中…";
    try {
      await callbacks.onSaveCloudTargets(siteInput?.value?.trim() ?? "", listArea?.value ?? "");
    } finally {
      saveCloudBtn.disabled = false;
      saveCloudBtn.textContent = "保存并立即探测";
    }
  });

  root.querySelectorAll<HTMLButtonElement>("[data-copy-text]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const text = btn.dataset.copyText ?? "";
      if (!text) return;
      const origLabel = btn.textContent || "复制";
      try {
        await navigator.clipboard.writeText(text);
        btn.textContent = "已复制 ✓";
        setTimeout(() => {
          btn.textContent = origLabel;
        }, 1800);
      } catch {
        state.notice = "浏览器剪贴板受限，请直接选中命令文本复制。";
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
    saveSharedBtn.textContent = "保存中…";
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
      saveSharedBtn.textContent = "保存范围与脱敏设置";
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
    if (!window.confirm("确定删除此多人共享大屏及其所有上报令牌与快照数据吗？该操作不可撤销。")) return;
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

  const overallBadge = `<span class="badge ${badgeClassForState(hi.overallState)}">${esc(infraStateLabel(hi.overallState))}</span>`;
  const heartbeatBadge =
    hi.staleMinutes === null
      ? `<span class="badge badge-neutral">待采集器首次上报</span>`
      : hi.isStale
        ? `<span class="badge badge-bad">心跳失联 ${hi.staleMinutes.toFixed(0)} 分钟（阈值 ${hi.staleThresholdMinutes}m）</span>`
        : `<span class="badge badge-ok">心跳 ${hi.staleMinutes.toFixed(1)} 分钟前</span>`;

  const noticeHtml = state.notice
    ? `<div class="notice-bar home-notice-bar" role="status">${esc(state.notice)}</div>`
    : "";

  const ownedSiteNames = snap
    ? snap.sites
        .filter((s) => !s.managedFriend)
        .map((s) => resolved.resolveSiteDisplayName(s.name))
        .join(" · ")
    : "";
  const shared = hi.sharedSpace;
  const canManage = shared ? shared.canManage : true;
  const tokenCount = hi.tenantSpace?.tokens.length ?? 0;
  const memberCount = shared?.members?.length ?? 0;

  const scopeBadgeHtml = shared
    ? `<span class="badge ${shared.canManage ? "badge-ok" : "badge-neutral"}">${shared.canManage ? "多人共享 · 空间管理" : "多人共享 · 只读查看"}</span><span class="badge badge-neutral">${esc(visibilityModeLabelZh(shared.visibilityMode))}</span>`
    : `<span class="badge badge-neutral">私人自管 · 仅 ${esc(hi.ownerEmail)} 可见 · AES-256-GCM</span>`;

  const pageTitle = shared ? shared.name : "我的私人监控空间";
  const pageSubtitle = shared
    ? shared.description ||
      (ownedSiteNames
        ? `${ownedSiteNames} 共享算力、存储与多节点实时遥测`
        : "多人共享状态大屏 · 查看权限与管理权限严格分离")
    : ownedSiteNames
      ? `${ownedSiteNames} 多站点网络拓扑、宿主机与异机存储实时遥测`
      : "个人独立加密空间 · 查看与管理合一，支持网页直配探活或单文件探针上报";

  const manageButtonsHtml = canManage
    ? `
        ${!shared && callbacks.onOpenCreateSharedSpace ? `<button type="button" id="open-create-shared-space-btn" class="btn btn-sm">+ 上架共享大屏</button>` : ""}
        <button type="button" id="toggle-tenant-access-btn" class="btn btn-sm ${state.showTenantAccess || !snap ? "btn-toggle-active" : ""}">${shared ? `空间管理与凭证 (${tokenCount} 令牌 · ${memberCount} 成员)` : `接入向导与凭证 (${tokenCount})`}</button>
        <button type="button" id="test-home-infra-alert-btn" class="btn btn-sm">${shared ? "测试空间告警" : "测试私人告警"}</button>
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
        <h2>${shared ? (canManage ? "等待共享大屏首次采集上报" : "该共享大屏正在等待空间管理员接入探针") : "等待你的私人采集器首次上报"}</h2>
        <p class="home-empty-hint">${
          shared
            ? canManage
              ? "你可以点击上方「一键预览算力集群示例」立即查看效果，或在算力节点部署单文件探针 <code>private-probe.py</code> 上报真实负载。"
              : "你已具备此多人共享大屏的只读查看权限；待空间管理员完成算力节点或服务探针接入后，此处将自动展示实时拓扑与资源占用。"
            : "你的个人加密空间已就绪（密钥与 OIDC <code>sub</code> 强绑定）。可在上方直接填写公网 URL 探活，或签发 <code>opls_</code> 令牌上报内网节点。"
        }</p>
      </section>
    `;
    bindCommonTenantActions(root, state, callbacks);
    return;
  }

  const ownedSites = snap.sites.filter((s) => !s.managedFriend);
  const ownedOnlineSites = ownedSites.filter((s) => s.connected).length;
  const ownedOnlineDevs = ownedSites.reduce((acc, s) => acc + s.deviceOnline, 0);
  const ownedTotalDevs = ownedSites.reduce((acc, s) => acc + s.deviceTotal, 0);
  const nodesOk = snap.localNodes.filter((n) => n.ok).length;
  const failingNode = snap.localNodes.find((n) => !n.ok);
  const backupsOk = snap.backups.filter((b) => b.ok).length;
  const latestBackup = snap.backups.find((b) => typeof b.ageHours === "number") ?? snap.backups[0];
  const primaryHomeLabel = resolved.resolveSiteDisplayName(
    ownedSites.find((s) => s.name.toLowerCase().includes("home"))?.name ?? ownedSites[0]?.name ?? "home",
  );

  const hasWanMbps =
    typeof snap.wan?.downloadMbps === "number" &&
    typeof snap.wan?.uploadMbps === "number" &&
    (snap.wan.downloadMbps > 0 || snap.wan.uploadMbps > 0);
  const wanValue = hasWanMbps
    ? `${snap.wan!.downloadMbps!.toFixed(0)} / ${snap.wan!.uploadMbps!.toFixed(0)} Mbps`
    : typeof snap.wan?.latencyMs === "number"
      ? `${snap.wan.latencyMs.toFixed(1)} ms`
      : "--";
  const wanSub = hasWanMbps
    ? `延迟 ${typeof snap.wan?.latencyMs === "number" ? `${snap.wan.latencyMs.toFixed(1)}ms` : "--"} · ${snap.wan?.clients ?? "--"} 台活跃终端`
    : `活跃终端 ${snap.wan?.clients ?? "--"} 台 · ${snap.wan?.source ?? "WAN Probe"}`;

  const isComputeClusterMode =
    Boolean(shared) ||
    (snap.pveHosts ?? []).some((h) => (h.gpus?.length ?? 0) > 0) ||
    (snap.userResources?.length ?? 0) > 0;

  let metricRailHtml = "";
  if (isComputeClusterMode) {
    const allHosts = snap.pveHosts ?? [];
    const liveHosts = allHosts.filter((h) => h.ok);
    const activeHostsForSum = liveHosts.length > 0 ? liveHosts : allHosts;

    // 1. CPU & Memory Pool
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
      if (hostCores > 0 && typeof h.cpuPct === "number") {
        usedCpuCores += (hostCores * Math.min(100, Math.max(0, h.cpuPct))) / 100;
      } else {
        usedCpuCores += Math.max(0, h.load1);
      }
      if (h.memTotalMib > 0) {
        totalMemMib += h.memTotalMib;
        usedMemMib += Math.max(0, h.memTotalMib - h.memAvailMib);
      }
    }
    const cpuPoolPct = totalCpuCores > 0 ? Math.round((usedCpuCores / totalCpuCores) * 100) : null;
    const memPoolPct = totalMemMib > 0 ? Math.round((usedMemMib / totalMemMib) * 100) : 0;
    const cpuValText =
      totalCpuCores > 0
        ? `${usedCpuCores.toFixed(1)} / ${totalCpuCores} 核`
        : `${nodesOk} / ${snap.localNodes.length} 节点`;
    const cpuSubText =
      totalMemMib > 0
        ? `内存 ${(usedMemMib / 1024).toFixed(0)} / ${(totalMemMib / 1024).toFixed(0)} GiB (${memPoolPct}%) · 在线宿主机 ${liveHosts.length}/${allHosts.length || snap.localNodes.length} 台`
        : `采集节点 ${snap.collectorHost} · ${fmtLocalTime(snap.collectedAt)}`;

    // 2. AI Accelerator Pool
    let discreteCardsTotal = 0;
    let discreteCardsIdle = 0;
    let discreteVramUsedMib = 0;
    let discreteVramTotalMib = 0;
    let appleUnifiedCount = 0;
    let appleMemUsedMib = 0;
    let appleMemTotalMib = 0;
    for (const h of activeHostsForSum) {
      for (const g of h.gpus ?? []) {
        if (g.vendor === "apple") {
          appleUnifiedCount += 1;
          if (typeof g.vramUsedMib === "number" && typeof g.vramTotalMib === "number") {
            appleMemUsedMib += g.vramUsedMib;
            appleMemTotalMib += g.vramTotalMib;
          }
          continue;
        }
        discreteCardsTotal += 1;
        const util = typeof g.utilPct === "number" ? g.utilPct : 0;
        const vpct =
          typeof g.vramUsedMib === "number" && typeof g.vramTotalMib === "number" && g.vramTotalMib > 0
            ? (g.vramUsedMib / g.vramTotalMib) * 100
            : 0;
        if (util < 15 && vpct < 20) discreteCardsIdle += 1;
        if (typeof g.vramUsedMib === "number" && typeof g.vramTotalMib === "number") {
          discreteVramUsedMib += g.vramUsedMib;
          discreteVramTotalMib += g.vramTotalMib;
        }
      }
    }
    const vramPoolPct =
      discreteVramTotalMib > 0 ? Math.round((discreteVramUsedMib / discreteVramTotalMib) * 100) : null;
    const aiValText =
      discreteCardsTotal > 0
        ? `空闲 ${discreteCardsIdle} / ${discreteCardsTotal} 卡`
        : appleUnifiedCount > 0
          ? `统一内存 ${appleUnifiedCount} 台`
          : "0 张加速卡";
    const aiBadgeClass =
      discreteCardsTotal > 0
        ? discreteCardsIdle > 0
          ? "badge-ok"
          : "badge-warn"
        : "badge-neutral";
    const aiBadgeText =
      vramPoolPct !== null
        ? `显存 ${vramPoolPct}%`
        : appleUnifiedCount > 0
          ? "Apple GPU"
          : "纯 CPU 节点";
    const aiSubText =
      discreteVramTotalMib > 0
        ? `显存已用 ${(discreteVramUsedMib / 1024).toFixed(1)} / ${(discreteVramTotalMib / 1024).toFixed(1)} GiB${appleUnifiedCount > 0 ? ` · 另有 ${appleUnifiedCount} 台统一内存节点` : ""}`
        : appleMemTotalMib > 0
          ? `统一内存已用 ${(appleMemUsedMib / 1024).toFixed(1)} / ${(appleMemTotalMib / 1024).toFixed(1)} GiB`
          : "待接入 GPU / PPU / NPU 节点或当前为纯 CPU 负载";

    // 3. Storage Capacity Pool (deduplicating shared network mounts by sharedKey)
    const rawVols =
      Array.isArray(snap.storageVolumes) && snap.storageVolumes.length > 0
        ? snap.storageVolumes
        : activeHostsForSum.flatMap((h) => h.storageVolumes ?? []);
    const dedupVols = new Map<string, { usedGib: number; totalGib: number; shared: boolean }>();
    rawVols.forEach((v, idx) => {
      if (!v || v.totalGib <= 0) return;
      const key = v.sharedKey ? `shared:${v.sharedKey}` : `local:${v.hostName ?? ""}:${v.id || idx}`;
      if (!dedupVols.has(key)) {
        dedupVols.set(key, { usedGib: v.usedGib, totalGib: v.totalGib, shared: Boolean(v.sharedKey) });
      }
    });
    let usedStorageGib = 0;
    let totalStorageGib = 0;
    let sharedVolCount = 0;
    for (const v of dedupVols.values()) {
      usedStorageGib += v.usedGib;
      totalStorageGib += v.totalGib;
      if (v.shared) sharedVolCount += 1;
    }
    const storagePoolPct =
      totalStorageGib > 0
        ? Math.round((usedStorageGib / totalStorageGib) * 100)
        : activeHostsForSum.length > 0
          ? Math.round(
              activeHostsForSum.reduce((acc, h) => acc + h.diskUsedPct, 0) / activeHostsForSum.length,
            )
          : 0;
    const storageValText =
      totalStorageGib > 0
        ? `${fmtStorageGib(usedStorageGib)} / ${fmtStorageGib(totalStorageGib)}`
        : `根盘均占 ${storagePoolPct}%`;
    const storageSubText =
      dedupVols.size > 0
        ? `共 ${dedupVols.size} 个存储卷${sharedVolCount > 0 ? `（含 ${sharedVolCount} 个共享网络卷已去重）` : ""}`
        : `异机备份 ${backupsOk}/${snap.backups.length} 项正常`;

    // 4. Per-User Attribution Overview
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
      users.length > 0 ? `${activeComputeUsers.length} 人在跑 · ${users.length} 人在册` : "待上报用户台账";
    const userSubBits = [
      topComputeUser && (topComputeUser.aiVramUsedGib > 0 || topComputeUser.cpuCoresUsed >= 0.1)
        ? `最高算力: ${topComputeUser.user}`
        : null,
      topStorageUser ? `最高存储: ${topStorageUser.user} (${fmtStorageGib(topStorageUser.storageUsedGib!)})` : null,
    ].filter(Boolean);

    metricRailHtml = `
      <section class="home-metric-rail" aria-label="计算集群三大资源总池与用户占用">
        <div class="rail-cell">
          <div class="rail-head">
            <span>CPU 与内存总池</span>
            <span class="badge ${cpuPoolPct !== null && cpuPoolPct >= 88 ? "badge-warn" : "badge-ok"}">${cpuPoolPct !== null ? `CPU ${cpuPoolPct}%` : "在线"}</span>
          </div>
          <div class="rail-val tabular">${esc(cpuValText)}</div>
          <div class="rail-sub">${esc(cpuSubText)}</div>
        </div>
        <div class="rail-cell">
          <div class="rail-head">
            <span>AI 算力与显存总池</span>
            <span class="badge ${aiBadgeClass}">${esc(aiBadgeText)}</span>
          </div>
          <div class="rail-val tabular">${esc(aiValText)}</div>
          <div class="rail-sub">${esc(aiSubText)}</div>
        </div>
        <div class="rail-cell">
          <div class="rail-head">
            <span>存储容量总池</span>
            <span class="badge ${storagePoolPct >= 88 ? "badge-warn" : "badge-ok"}">已用 ${storagePoolPct}%</span>
          </div>
          <div class="rail-val tabular">${esc(storageValText)}</div>
          <div class="rail-sub">${esc(storageSubText)}</div>
        </div>
        <div class="rail-cell">
          <div class="rail-head">
            <span>用户算力与存储占用</span>
            <span class="badge ${users.length > 0 ? "badge-ok" : "badge-neutral"}">${users.length > 0 ? "用户级归因" : "待采集"}</span>
          </div>
          <div class="rail-val tabular">${esc(userValText)}</div>
          <div class="rail-sub">${esc(userSubBits.join(" · ") || "按账号汇总 GPU / CPU / 存储目录")}</div>
        </div>
      </section>
    `;
  } else {
    metricRailHtml = `
      <section class="home-metric-rail" aria-label="关键运行指标">
        <div class="rail-cell">
          <div class="rail-head">
            <span>${esc(primaryHomeLabel)} WAN 出口</span>
            <span class="badge ${typeof snap.wan?.latencyMs === "number" ? "badge-ok" : "badge-neutral"}">${esc(snap.wan?.source ?? "WAN")}</span>
          </div>
          <div class="rail-val tabular">${esc(wanValue)}</div>
          <div class="rail-sub">${esc(wanSub)}</div>
        </div>
        <div class="rail-cell">
          <div class="rail-head">
            <span>自有站点与网络</span>
            <span class="badge ${ownedOnlineSites === ownedSites.length ? "badge-ok" : "badge-warn"}">${ownedOnlineSites}/${ownedSites.length} 在线</span>
          </div>
          <div class="rail-val tabular">${ownedOnlineDevs} / ${ownedTotalDevs} 台设备</div>
          <div class="rail-sub">${esc(ownedSiteNames || primaryHomeLabel)}</div>
        </div>
        <div class="rail-cell">
          <div class="rail-head">
            <span>核心算力与存储</span>
            <span class="badge ${nodesOk === snap.localNodes.length ? "badge-ok" : "badge-bad"}">${nodesOk}/${snap.localNodes.length} 健康</span>
          </div>
          <div class="rail-val tabular">${nodesOk} / ${snap.localNodes.length} 节点</div>
          <div class="rail-sub">
            ${
              failingNode
                ? `<button type="button" class="btn-inline-link" data-jump-tab="home" data-jump-node="${esc(failingNode.id)}">定位异常：${esc(failingNode.name)} →</button>`
                : `采集节点 ${esc(snap.collectorHost)} · ${fmtLocalTime(snap.collectedAt)}`
            }
          </div>
        </div>
        <div class="rail-cell">
          <div class="rail-head">
            <span>异机冷热备份</span>
            <span class="badge ${backupsOk === snap.backups.length ? "badge-ok" : "badge-warn"}">${backupsOk}/${snap.backups.length} 就绪</span>
          </div>
          <div class="rail-val tabular">${latestBackup && typeof latestBackup.ageHours === "number" ? `${latestBackup.ageHours.toFixed(1)} 小时前` : `${backupsOk}/${snap.backups.length} 项`}</div>
          <div class="rail-sub">${latestBackup ? esc(latestBackup.name) : "等待首轮快照"}</div>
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
      label: resolved.resolveSiteDisplayName(homeSite?.name ?? "home"),
      titleAttr: homeSite?.name ?? "Primary Home",
      state: homeSite ? (homeSite.connected ? homeSite.state : "outage") : hi.overallState,
      count: homeSite ? `${homeSite.deviceOnline}/${homeSite.deviceTotal}` : undefined,
    },
    ...(snap.sites.length > 1
      ? [
          {
            id: "multi-site",
            label: "多站点全景",
            titleAttr: "多站点全景",
            state: combineWorstState(ownedSites.map((s) => (s.connected ? s.state : "outage"))),
            count: `${ownedSites.length} 站`,
          },
        ]
      : []),
    ...otherSites.map((s) => ({
      id: `site:${s.id}`,
      label: resolved.resolveSiteDisplayName(s.name),
      titleAttr: s.name,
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
          <button type="button" class="topo-tab-move-btn" data-move-tab="${esc(t.id)}" data-move-dir="-1" aria-label="左移 ${esc(t.label)}" ${idx === 0 ? "disabled" : ""}>←</button>
          <button type="button" class="topo-tab-move-btn" data-move-tab="${esc(t.id)}" data-move-dir="1" aria-label="右移 ${esc(t.label)}" ${idx === tabs.length - 1 ? "disabled" : ""}>→</button>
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
    <button type="button" id="topo-tab-reorder-btn" class="btn btn-sm topo-tab-reorder-btn ${state.tabReorderMode ? "btn-toggle-active" : ""}" title="拖拽页签或点击箭头调整顺序">${state.tabReorderMode ? "完成" : "页签排序"}</button>
    ${state.tabReorderMode && state.tabOrder.length > 0 ? `<button type="button" id="topo-tab-order-reset" class="btn btn-sm topo-tab-reorder-btn">恢复默认</button>` : ""}
  `
      : "";

  const apGroup2703Id = resolved.home.apGroups.wired2703.id;
  const apGroup2603Id = resolved.home.apGroups.wired2603.id;
  const allApsExpanded = state.expandedGroups.has(apGroup2703Id) && state.expandedGroups.has(apGroup2603Id);
  const expandableApCount = state.activeTab === "home" ? countExpandableHomeAps(snap) : 0;
  const expandApsBtnHtml =
    expandableApCount > 0
      ? `<button type="button" id="toggle-expand-aps-btn" class="btn btn-sm ${allApsExpanded || state.expandedGroups.size > 0 ? "btn-toggle-active" : ""}" aria-pressed="${allApsExpanded ? "true" : "false"}">${allApsExpanded ? "折叠全部 AP" : `展开全部 AP (${expandableApCount})`}</button>`
      : "";

  const orientationToggleHtml =
    state.activeTab !== "multi-site"
      ? `<button type="button" id="topo-orientation-btn" class="btn btn-sm ${effectiveOrientation === "vertical" ? "btn-toggle-active" : ""}" title="切换纵向分层与横向全景布局">${effectiveOrientation === "vertical" ? "纵向分层" : "横向全景"}</button>`
      : "";

  const inspectorToggleBtnHtml = `<button type="button" id="topo-inspector-toggle-btn" class="btn btn-sm ${state.inspectorOpen ? "btn-toggle-active" : ""}" aria-expanded="${state.inspectorOpen ? "true" : "false"}">${state.inspectorOpen ? "收起详情" : "节点详情"}</button>`;
  const fullscreenBtnHtml = `<button type="button" id="topo-fullscreen-btn" class="btn btn-sm ${state.fullscreen ? "btn-toggle-active" : ""}" aria-pressed="${state.fullscreen ? "true" : "false"}">${state.fullscreen ? "退出全屏" : "全屏视图"}</button>`;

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
    <section class="${workspaceClasses}" aria-label="网络与设备拓扑图">
      ${renderBlueprintFrameHeader(frameTitle, fullscreenBtnHtml)}
      <div class="topo-toolbar">
        <div class="topo-tablist-wrap">
          <div class="topo-tablist" role="tablist" aria-label="站点拓扑视图">${tabButtonsHtml}</div>
          ${tabReorderControlsHtml}
        </div>
        <div class="topo-controls-right">
          ${orientationToggleHtml}
          ${expandApsBtnHtml}
          <div class="topo-zoom-group" role="group" aria-label="画布缩放控制">
            <button type="button" class="btn btn-sm ${state.zoom === "fit" ? "btn-toggle-active" : ""}" id="topo-zoom-fit" title="适配当前容器宽度（保留字体可读下限）">适配画布</button>
            <button type="button" class="btn btn-sm" id="topo-zoom-out" aria-label="缩小拓扑">−</button>
            <button type="button" class="btn btn-sm tabular" id="topo-zoom-reset" title="100% 原始清晰尺寸">${state.zoom === "fit" ? "1:1" : `${Math.round(state.zoom * 100)}%`}</button>
            <button type="button" class="btn btn-sm" id="topo-zoom-in" aria-label="放大拓扑">+</button>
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
              <span class="legend-item"><i class="legend-line"></i>实线 有线/主链</span>
              <span class="legend-item"><i class="legend-line legend-line-dash"></i>虚线 Mesh/备线</span>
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
        <span class="mono">点击节点打开详情抽屉 · 拖拽平移 · Ctrl/⌘+滚轮缩放</span>
      </div>
    </section>
  `;

  const coordinationHtml = renderClusterCoordinationSection(snap, { isSharedCompute: Boolean(shared) });
  const userResourcesHtml = renderUserResourcesSection(snap, state, { isSharedCompute: Boolean(shared) });
  const opsSplitHtml = renderOpsSplitSection(hi, snap, data.generatedAt, buildDateSeriesFn);

  root.innerHTML = isComputeClusterMode
    ? [
        headerHtml,
        noticeHtml,
        state.showTenantAccess ? renderTenantAccessPanel(hi, state) : "",
        metricRailHtml,
        coordinationHtml,
        userResourcesHtml,
        opsSplitHtml,
        topologySectionHtml,
        renderInventorySection(snap, state),
        renderBackupsSection(snap),
      ].join("")
    : [
        headerHtml,
        noticeHtml,
        state.showTenantAccess ? renderTenantAccessPanel(hi, state) : "",
        metricRailHtml,
        topologySectionHtml,
        userResourcesHtml,
        renderInventorySection(snap, state),
        renderBackupsSection(snap),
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
      state.activeTab = tab;
      state.selectedNodeId = node;
      state.inspectorOpen = true;
      callbacks.onStateChange();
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

  document.getElementById("toggle-friend-devices")?.addEventListener("change", (ev) => {
    state.showFriendDevices = Boolean((ev.currentTarget as HTMLInputElement).checked);
    callbacks.onStateChange();
  });
}
