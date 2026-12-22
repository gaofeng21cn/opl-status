import type { HomeInfraStoredSnapshot, HomeInfraUserResourceUsage } from "../../src/types.ts";
import { esc } from "../shared/format.ts";
import { compactStorageVolumeLabel, localizeDynamicText, tr } from "../shared/i18n.ts";
import { fmtStorageGib } from "./storage-pools.ts";
import type { HomeInfraPageState, UserResourceSortBy } from "./types.ts";

export function renderUserResourcesSection(
  snap: HomeInfraStoredSnapshot,
  state: Pick<HomeInfraPageState, "userSortBy" | "showAllUsers">,
  opts: { isSharedCompute?: boolean } = {},
): string {
  const users: HomeInfraUserResourceUsage[] = Array.isArray(snap.userResources) ? snap.userResources : [];
  if (users.length === 0) {
    if (!opts.isSharedCompute) return "";
    return `
      <section class="section-card" aria-label="${esc(tr("用户级算力与存储占用台账", "Per-User Compute & Storage Ledger"))}">
        <div class="subpack-header" style="padding:0;border:0;background:transparent;margin-bottom:8px">
          <div>
            <h2 style="margin:0">${esc(tr("用户级算力与存储占用台账", "Per-User Compute & Storage Ledger"))}</h2>
            <p class="region-subtitle" style="margin:3px 0 0">${esc(tr("按用户账号跨节点汇总 AI 加速卡/显存、CPU 核数/内存与各存储卷目录占用（共享 NFS 目录自动去重）", "Aggregates AI accelerators/VRAM, CPU cores/RAM, and volume usage per user across nodes (shared NFS deduplicated)"))}</p>
          </div>
          <span class="badge badge-neutral">${esc(tr("待探针上报用户明细", "Awaiting Per-User Metrics"))}</span>
        </div>
        <p class="home-empty-hint">${tr(
          "在实验室 Linux / macOS 算力服务器部署 <code>private-probe.py</code>（v1.2+）后，系统将自动采集各用户的进程 CPU/内存、AI 卡显存 PID 归属与用户目录存储占用，并在此实时汇总排序。",
          "Deploy <code>private-probe.py</code> (v1.2+) on Linux or macOS compute servers to automatically attribute process CPU/RAM, GPU VRAM PIDs, and directory storage per user.",
        )}</p>
      </section>
    `;
  }

  const sortBy: UserResourceSortBy = state.userSortBy ?? "ai";
  const sorted = [...users].sort((a, b) => {
    if (sortBy === "cpu") {
      return (
        b.cpuCoresUsed - a.cpuCoresUsed ||
        b.memUsedGib - a.memUsedGib ||
        b.aiVramUsedGib - a.aiVramUsedGib ||
        (b.storageUsedGib ?? 0) - (a.storageUsedGib ?? 0)
      );
    }
    if (sortBy === "storage") {
      return (
        (b.storageUsedGib ?? -1) - (a.storageUsedGib ?? -1) ||
        b.aiVramUsedGib - a.aiVramUsedGib ||
        b.cpuCoresUsed - a.cpuCoresUsed
      );
    }
    return (
      b.aiVramUsedGib - a.aiVramUsedGib ||
      b.aiCardCount - a.aiCardCount ||
      b.cpuCoresUsed - a.cpuCoresUsed ||
      (b.storageUsedGib ?? 0) - (a.storageUsedGib ?? 0)
    );
  });

  const maxVram = Math.max(1, ...users.map((u) => u.aiVramUsedGib));
  const maxCpu = Math.max(1, ...users.map((u) => u.cpuCoresUsed));
  const maxStorage = Math.max(1, ...users.map((u) => u.storageUsedGib ?? 0));
  const trackedStorageUsers = users.filter((u) => typeof u.storageUsedGib === "number" && u.storageUsedGib > 0).length;

  const sortPills: Array<{ id: UserResourceSortBy; label: string }> = [
    { id: "ai", label: tr("按 AI 显存", "By VRAM") },
    { id: "cpu", label: tr("按 CPU 核数", "By CPU Cores") },
    { id: "storage", label: tr("按存储空间", "By Storage") },
  ];

  const DEFAULT_VISIBLE_LIMIT = 16;
  const canCollapseList = sorted.length > 18;
  const visibleRows = canCollapseList && !state.showAllUsers ? sorted.slice(0, DEFAULT_VISIBLE_LIMIT) : sorted;

  const rowsHtml = visibleRows
    .map((u) => {
      const hasAi = u.aiCardCount > 0 || u.aiVramUsedGib > 0;
      const hasCpu = u.cpuCoresUsed >= 0.05 || u.memUsedGib >= 0.2;
      const hasPositiveStorage = typeof u.storageUsedGib === "number" && u.storageUsedGib > 0;
      const isZeroScannedStorage = u.storageUsedGib === 0;
      const vramBarPct = hasAi ? Math.max(4, Math.min(100, Math.round((u.aiVramUsedGib / maxVram) * 100))) : 0;
      const cpuBarPct = hasCpu ? Math.max(4, Math.min(100, Math.round((u.cpuCoresUsed / maxCpu) * 100))) : 0;
      const storageBarPct = hasPositiveStorage
        ? Math.max(4, Math.min(100, Math.round(((u.storageUsedGib ?? 0) / maxStorage) * 100)))
        : 0;

      const breakdownItems = Array.isArray(u.storageBreakdown) ? u.storageBreakdown : [];
      const shownBreakdown = breakdownItems.slice(0, 3);
      const hiddenBreakdown = breakdownItems.slice(3);
      const hiddenTooltip = hiddenBreakdown
        .map((item) => `${compactStorageVolumeLabel(item.label)} ${fmtStorageGib(item.usedGib)}`)
        .join(" · ");
      const breakdownPillsHtml =
        shownBreakdown.length > 0
          ? `<div class="user-vol-pills">${shownBreakdown
              .map(
                (item) =>
                  `<span class="user-vol-pill mono" title="${esc(localizeDynamicText(item.label))}"><span>${esc(compactStorageVolumeLabel(item.label))}</span><strong>${esc(fmtStorageGib(item.usedGib))}</strong></span>`,
              )
              .join("")}${
              hiddenBreakdown.length > 0
                ? `<span class="user-vol-pill mono" title="${esc(hiddenTooltip)}">+${hiddenBreakdown.length}</span>`
                : ""
            }</div>`
          : "";

      const hostsHtml =
        u.activeHosts && u.activeHosts.length > 0
          ? `<div class="coord-chip-list">${u.activeHosts
              .map((h) => `<span class="badge badge-ok mono">${esc(h)}</span>`)
              .join("")}</div>`
          : `<span class="badge badge-neutral">${esc(tr("算力空闲 · 仅占存储", "Compute Idle · Storage Only"))}</span>`;

      const storageCellHtml = hasPositiveStorage
        ? `<div class="mono"><strong>${esc(fmtStorageGib(u.storageUsedGib!))}</strong></div>
           ${breakdownPillsHtml}
           <div class="budget-meter" style="margin-top:5px;height:5px"><div class="budget-meter-fill" style="width:${storageBarPct}%"></div></div>`
        : isZeroScannedStorage
          ? `<span class="user-storage-zero mono">${esc(tr("< 0.1 GiB · 无独立占盘", "< 0.1 GiB"))}</span>`
          : `<span style="color:var(--text-muted)">${esc(tr("待统计", "Pending"))}</span>`;

      const displayUser = u.user || u.displayName || u.account || u.userId || "unknown";
      return `
        <tr>
          <th scope="row">
            <div class="inv-name-cell">
              <span class="status-dot status-${hasAi || hasCpu ? "operational" : "unknown"}"></span>
              <div style="min-width:0">
                <div class="inv-name-line">
                  <strong class="mono">${esc(localizeDynamicText(displayUser))}</strong>
                  ${u.topCommand ? `<span class="inv-kind-pill inv-kind-vm mono">${esc(u.topCommand)}</span>` : ""}
                </div>
                <div class="resource-id-sub mono">${esc(u.procCount > 0 ? tr(`${u.procCount} 个活跃计算进程`, `${u.procCount} active compute proc(s)`) : tr("当前无活跃计算进程", "No active compute processes"))}</div>
              </div>
            </div>
          </th>
          <td data-label="${esc(tr("AI 算力与显存", "AI & VRAM"))}" class="mono coord-metric-col">
            ${
              hasAi
                ? `<div><strong>${esc(tr(`${u.aiCardCount} 卡`, `${u.aiCardCount} GPU`))}</strong> · ${esc(tr(`${u.aiVramUsedGib.toFixed(1)} GiB 显存`, `${u.aiVramUsedGib.toFixed(1)} GiB VRAM`))}</div>
                   <div class="budget-meter" style="margin-top:4px;height:5px"><div class="budget-meter-fill" style="width:${vramBarPct}%"></div></div>`
                : `<span style="color:var(--text-muted)">${esc(tr("0 卡", "0 GPU"))}</span>`
            }
          </td>
          <td data-label="${esc(tr("CPU 与内存", "CPU & RAM"))}" class="mono coord-metric-col">
            ${
              hasCpu
                ? `<div><strong>${esc(tr(`${u.cpuCoresUsed.toFixed(1)} 核`, `${u.cpuCoresUsed.toFixed(1)} Cores`))}</strong> · ${esc(tr(`${u.memUsedGib.toFixed(1)} GiB 内存`, `${u.memUsedGib.toFixed(1)} GiB RAM`))}</div>
                   <div class="budget-meter" style="margin-top:4px;height:5px"><div class="budget-meter-fill" style="width:${cpuBarPct}%"></div></div>`
                : `<span style="color:var(--text-muted)">${esc(tr("空闲", "Idle"))}</span>`
            }
          </td>
          <td data-label="${esc(tr("存储占用", "Storage"))}">${storageCellHtml}</td>
          <td data-label="${esc(tr("在跑节点", "Active Nodes"))}">${hostsHtml}</td>
        </tr>
      `;
    })
    .join("");

  const expandFooterHtml = canCollapseList
    ? `<div class="user-ledger-footer">
        <button type="button" class="btn btn-sm" data-toggle-all-users="1">${esc(
          state.showAllUsers
            ? tr(`收起至前 ${DEFAULT_VISIBLE_LIMIT} 位成员 ▴`, `Collapse to top ${DEFAULT_VISIBLE_LIMIT} members ▴`)
            : tr(`展开全部 ${sorted.length} 位在册成员（含休眠占盘台账）▾`, `Show all ${sorted.length} tracked members (incl. dormant storage) ▾`),
        )}</button>
      </div>`
    : "";

  return `
    <section class="section-card" aria-label="${esc(tr("用户级算力与存储占用台账", "Per-User Compute & Storage Ledger"))}">
      <div class="inv-header">
        <div>
          <h2>${esc(tr("用户级算力与存储占用台账", "Per-User Compute & Storage Ledger"))}</h2>
          <p class="region-subtitle">${esc(tr("跨节点实时汇总每位用户的 AI 加速卡与显存、CPU 核数与内存、以及共享/本地存储空间占用（共享卷自动去重）", "Live cross-node summary of each user's GPU & VRAM, CPU cores & RAM, and shared/local volume consumption (deduplicated)"))}</p>
        </div>
        <div class="inv-controls">
          ${trackedStorageUsers > 0 ? `<span class="badge badge-neutral">${esc(tr(`已归因存储 ${trackedStorageUsers} 人`, `${trackedStorageUsers} storage-attributed`))}</span>` : ""}
          <div class="inv-filters" role="group" aria-label="${esc(tr("用户资源排序维度", "Sort user resources by"))}">
            ${sortPills
              .map(
                (p) =>
                  `<button type="button" class="btn btn-sm ${sortBy === p.id ? "btn-toggle-active" : ""}" data-user-sort="${p.id}">${esc(p.label)}</button>`,
              )
              .join("")}
          </div>
        </div>
      </div>
      <div class="table-wrapper" tabindex="0">
        <table class="billing-table home-inventory-table">
          <thead>
            <tr>
              <th>${esc(tr("用户账号与主进程", "User & Top Command"))}</th>
              <th>${esc(tr("AI 算力与显存占用", "AI Accelerators & VRAM"))}</th>
              <th>${esc(tr("CPU 核数与内存占用", "CPU Cores & RAM"))}</th>
              <th>${esc(tr("存储空间占用（分卷明细）", "Storage Usage (Per Volume)"))}</th>
              <th>${esc(tr("当前在跑节点", "Active Hosts"))}</th>
            </tr>
          </thead>
          <tbody>${rowsHtml}</tbody>
        </table>
      </div>
      ${expandFooterHtml}
    </section>
  `;
}
