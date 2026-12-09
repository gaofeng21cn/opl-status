import type {
  HealthState,
  HomeInfraPveHostVitals,
  HomeInfraSiteDevice,
  HomeInfraStoredSnapshot,
  HomeInfraView,
} from "../../src/types.ts";
import { renderBlueprintInspector } from "../shared/blueprint-topology.ts";
import {
  badgeClassForState,
  deliveryStatusBadge,
  esc,
  fmtBytes,
  fmtLocalTime,
  guestStatusLabel,
  infraStateLabel,
} from "../shared/format.ts";
import { deviceStatusToHealth, isGatewayDevice, nodeMetricsFromRecord, unifiStatusZh } from "./layout.ts";
import {
  HOME_DEDUP_LOCAL_SHORTNAMES,
  HOME_SWITCH_SHORTNAMES,
  HOME_TOPOLOGY_CONFIG,
  matchHomeDeviceRole,
  resolveSiteDeviceCanonicalMeta,
  resolveSiteDisplayName,
} from "./topology-config.ts";
import type {
  HomeInfraPageState,
  InventoryDomainFilter,
  InventoryEntityKind,
  InventoryRow,
  TopoGraph,
  TopoNode,
} from "./types.ts";

export function renderInspectorPanel(
  node: TopoNode | undefined,
  graph: TopoGraph,
  opts: { showCloseBtn?: boolean; drawerMode?: boolean } = {},
): string {
  return renderBlueprintInspector(node, graph, {
    emptyHint: "点击拓扑图中任意网关、交换机、AP、存储或虚拟化节点查看实时参数与下联清单。",
    showCloseBtn: opts.showCloseBtn,
    drawerMode: opts.drawerMode,
  });
}

function isGroupExpanded(expanded: boolean | ReadonlySet<string>, groupId: string): boolean {
  return typeof expanded === "boolean" ? expanded : expanded.has(groupId);
}

export function resolveHomeDeviceTopoTarget(
  dev: HomeInfraSiteDevice,
  expanded: boolean | ReadonlySet<string>,
): { targetTab: string; targetNodeId: string } {
  const cfg = HOME_TOPOLOGY_CONFIG;
  switch (matchHomeDeviceRole(dev)) {
    case "gateway":
      return { targetTab: "home", targetNodeId: cfg.gateway.id };
    case "sw-poe":
      return { targetTab: "home", targetNodeId: cfg.swPoe.id };
    case "sw-liyixue":
      return { targetTab: "home", targetNodeId: cfg.swLiyixue.id };
    case "ap-ceiling":
      return { targetTab: "home", targetNodeId: cfg.apCeiling.id };
    case "ups":
      return { targetTab: "home", targetNodeId: cfg.ups.id };
    case "rps":
      return { targetTab: "home", targetNodeId: cfg.rps.id };
    case "mesh-guest":
      return { targetTab: "home", targetNodeId: cfg.meshGuest.id };
    case "mesh-living":
      return { targetTab: "home", targetNodeId: cfg.meshLiving.id };
    case "camera":
      return { targetTab: "home", targetNodeId: cfg.camera.id };
    case "ap-2703":
      return {
        targetTab: "home",
        targetNodeId: isGroupExpanded(expanded, cfg.apGroups.wired2703.id)
          ? `ap:${dev.name}`
          : cfg.apGroups.wired2703.id,
      };
    case "ap-2603":
      return {
        targetTab: "home",
        targetNodeId: isGroupExpanded(expanded, cfg.apGroups.wired2603.id)
          ? `ap:${dev.name}`
          : cfg.apGroups.wired2603.id,
      };
    default:
      return { targetTab: "home", targetNodeId: "home-other-devs" };
  }
}

function resolveLocalNodeCanonical(id: string, fallbackName: string, category: string): {
  assetId: string;
  name: string;
  model: string;
  domain: InventoryRow["domain"];
  domains?: InventoryRow["domains"];
  domainLabel: string;
  entityKind: InventoryEntityKind;
  parentAssetId?: string;
  guestTag?: string;
  childCount?: number;
} {
  const cfg = HOME_TOPOLOGY_CONFIG;
  switch (id) {
    case cfg.gateway.id:
      return {
        assetId: cfg.gateway.assetId,
        name: cfg.gateway.defaultName,
        model: cfg.gateway.defaultModel,
        domain: "network",
        domainLabel: "核心网关",
        entityKind: "physical",
      };
    case cfg.r76s1.id:
      return {
        assetId: cfg.r76s1.assetId,
        name: cfg.r76s1.defaultName,
        model: cfg.r76s1.defaultModel,
        domain: "compute",
        domainLabel: "物理宿主机",
        entityKind: "host",
        childCount: 1,
      };
    case cfg.router.id:
      return {
        assetId: cfg.router.assetId,
        name: cfg.router.defaultName,
        model: cfg.router.defaultModel,
        domain: "network",
        domains: ["network", "compute"],
        domainLabel: "分流边界路由",
        entityKind: "vm",
        parentAssetId: cfg.r76s1.assetId,
        guestTag: "VM 100",
      };
    case cfg.r76s2.id:
      return {
        assetId: cfg.r76s2.assetId,
        name: cfg.r76s2.defaultName,
        model: cfg.r76s2.defaultModel,
        domain: "compute",
        domainLabel: "物理宿主机",
        entityKind: "host",
        childCount: 2,
      };
    case cfg.unas.id:
      return {
        assetId: cfg.unas.assetId,
        name: cfg.unas.defaultName,
        model: cfg.unas.defaultModel,
        domain: "storage",
        domainLabel: "存储与 NAS",
        entityKind: "physical",
      };
    case cfg.rs422.id:
      return {
        assetId: cfg.rs422.assetId,
        name: cfg.rs422.defaultName,
        model: cfg.rs422.defaultModel,
        domain: "storage",
        domainLabel: "全闪热存储",
        entityKind: "physical",
      };
    case cfg.haos.id:
      return {
        assetId: cfg.haos.assetId,
        name: cfg.haos.defaultName,
        model: cfg.haos.defaultModel,
        domain: "compute",
        domainLabel: "智能家居中枢",
        entityKind: "vm",
        parentAssetId: cfg.r76s2.assetId,
        guestTag: "VM 101",
      };
    case cfg.scrypted.id:
      return {
        assetId: cfg.scrypted.assetId,
        name: cfg.scrypted.defaultName,
        model: cfg.scrypted.defaultModel,
        domain: "compute",
        domainLabel: "视频桥接容器",
        entityKind: "lxc",
        parentAssetId: cfg.r76s2.assetId,
        guestTag: "LXC 102",
      };
    case cfg.ups.id:
      return {
        assetId: cfg.ups.assetId,
        name: cfg.ups.defaultName,
        model: cfg.ups.defaultModel,
        domain: "power",
        domainLabel: "电源保护",
        entityKind: "physical",
      };
    case cfg.rps.id:
      return {
        assetId: cfg.rps.assetId,
        name: cfg.rps.defaultName,
        model: cfg.rps.defaultModel,
        domain: "power",
        domainLabel: "电源保护",
        entityKind: "physical",
      };
    default:
      return {
        assetId: id,
        name: fallbackName,
        model: category.toUpperCase(),
        domain: category === "nas" ? "storage" : category === "power" ? "power" : category === "gateway" || category === "router" ? "network" : "compute",
        domainLabel: category === "nas" ? "存储与 NAS" : category === "power" ? "电源保护" : "算力与服务",
        entityKind: "physical",
      };
  }
}

function inventorySiteRank(row: InventoryRow): number {
  if (row.managedFriend) return 4;
  if (row.siteLabel === "家庭主网") return 0;
  if (row.siteLabel === "实验室") return 1;
  if (row.siteLabel === "医院驻点") return 2;
  return 3;
}

function inventoryTierRank(row: InventoryRow): number {
  const id = row.assetId ?? "";
  if (id.includes("-ont-") || id.includes("-cpe-") || (!row.parentAssetId && id.includes("-br-"))) return 10;
  if (id.includes("-gw-") || row.domainLabel.includes("网关")) return 20;
  if (id.includes("-sw-") || row.domainLabel === "核心交换") return 30;
  if (row.entityKind === "host" || id.includes("-hv-") || row.domain === "compute") return 40;
  if (row.domain === "storage" || id.includes("-nas-")) return 50;
  if (id.includes("-ap-2703-")) return 60;
  if (id.includes("-ap-2702-")) return 62;
  if (id.includes("-ap-2603-")) return 64;
  if (id.includes("-ap-") || id.includes("-wifi-") || row.domainLabel === "无线 AP") return 66;
  if (id.includes("-cam-") || id.includes("-kvm-") || row.domainLabel === "Protect 安防") return 70;
  if (id.includes("-pwr-ups")) return 80;
  if (id.includes("-pwr-rps")) return 81;
  if (row.domain === "power" || id.includes("-pwr-")) return 82;
  return 90;
}

function compareRootInventoryRows(a: InventoryRow, b: InventoryRow): number {
  const siteDiff = inventorySiteRank(a) - inventorySiteRank(b);
  if (siteDiff !== 0) return siteDiff;
  if (a.siteLabel !== b.siteLabel) {
    const labelDiff = a.siteLabel.localeCompare(b.siteLabel, "zh-CN");
    if (labelDiff !== 0) return labelDiff;
  }
  const tierDiff = inventoryTierRank(a) - inventoryTierRank(b);
  if (tierDiff !== 0) return tierDiff;
  return (a.assetId ?? a.name).localeCompare(b.assetId ?? b.name, "en", { numeric: true });
}

function extractGuestVmid(tag?: string): number {
  if (!tag) return Number.MAX_SAFE_INTEGER;
  const m = /(\d+)/.exec(tag);
  return m ? Number(m[1]) : Number.MAX_SAFE_INTEGER;
}

function compareGuestInventoryRows(a: InventoryRow, b: InventoryRow): number {
  const vmidDiff = extractGuestVmid(a.guestTag) - extractGuestVmid(b.guestTag);
  if (vmidDiff !== 0) return vmidDiff;
  if (a.entityKind !== b.entityKind) {
    if (a.entityKind === "vm") return -1;
    if (b.entityKind === "vm") return 1;
  }
  return (a.assetId ?? a.name).localeCompare(b.assetId ?? b.name, "en", { numeric: true });
}

export function buildInventoryRows(
  snap: HomeInfraStoredSnapshot,
  expanded: boolean | ReadonlySet<string>,
): InventoryRow[] {
  const localRows: InventoryRow[] = [];

  for (const n of snap.localNodes) {
    const canon = resolveLocalNodeCanonical(n.id, n.name, n.category);
    const metricText = nodeMetricsFromRecord(n.metrics)
      .slice(0, 3)
      .map((m) => `${m.label}: ${m.value}`)
      .join(" · ");

    localRows.push({
      assetId: canon.assetId,
      name: canon.name,
      modelOrRole: canon.model,
      domain: canon.domain,
      domains: canon.domains,
      domainLabel: canon.domainLabel,
      entityKind: canon.entityKind,
      parentAssetId: canon.parentAssetId,
      guestTag: canon.guestTag,
      childCount: canon.childCount,
      siteLabel: "家庭主网",
      ip: n.ip,
      state: n.state,
      statusText: n.ok ? (typeof n.latencyMs === "number" ? `在线 · ${n.latencyMs}ms` : "在线") : "异常",
      summary: metricText || n.summary,
      targetTab: "home",
      targetNodeId: n.id,
      managedFriend: false,
    });
  }

  const siteRows: InventoryRow[] = [];
  for (const site of snap.sites) {
    const isHome = !site.managedFriend && site.name.toLowerCase().includes("home");
    const friend = Boolean(site.managedFriend);
    const siteZh = resolveSiteDisplayName(site.name);
    for (const dev of site.devices) {
      if (isHome && HOME_DEDUP_LOCAL_SHORTNAMES.has(dev.shortname.toUpperCase())) {
        continue;
      }
      const isGw = isGatewayDevice(site, dev);
      const canon = resolveSiteDeviceCanonicalMeta(site.name, dev, isGw);
      const target = isHome
        ? resolveHomeDeviceTopoTarget(dev, expanded)
        : {
            targetTab: `site:${site.id}`,
            targetNodeId: isGw ? `site:${site.id}` : `${site.id}:${dev.name}`,
          };

      const homeRole = isHome ? matchHomeDeviceRole(dev) : null;
      const isPower = homeRole === "ups" || homeRole === "rps";
      const isCamera = homeRole === "camera" || dev.productLine === "protect";
      const isSwitch = HOME_SWITCH_SHORTNAMES.has(dev.shortname.toUpperCase());
      siteRows.push({
        assetId: canon.assetId,
        name: canon.displayName,
        modelOrRole: dev.model,
        domain: isPower ? "power" : "network",
        domainLabel: isPower
          ? "电源保护"
          : isSwitch
            ? "核心交换"
            : isGw
              ? "站点网关"
              : isCamera
                ? "Protect 安防"
                : "无线 AP",
        entityKind: "physical",
        siteLabel: siteZh,
        ip: dev.ip || "--",
        state: deviceStatusToHealth(dev.status, friend),
        statusText: unifiStatusZh(dev.status),
        summary: [dev.shortname, dev.version ? `v${dev.version}` : ""].filter(Boolean).join(" · "),
        targetTab: target.targetTab,
        targetNodeId: target.targetNodeId,
        managedFriend: friend,
      });
    }
  }

  const combined = [...localRows, ...siteRows];
  const guestsByHost = new Map<string, InventoryRow[]>();
  const rootRows: InventoryRow[] = [];

  for (const r of combined) {
    if (r.parentAssetId) {
      const list = guestsByHost.get(r.parentAssetId) ?? [];
      list.push(r);
      guestsByHost.set(r.parentAssetId, list);
    } else {
      rootRows.push(r);
    }
  }

  rootRows.sort(compareRootInventoryRows);
  for (const list of guestsByHost.values()) {
    list.sort(compareGuestInventoryRows);
  }

  const orderedRows: InventoryRow[] = [];
  const emitted = new Set<InventoryRow>();
  for (const r of rootRows) {
    orderedRows.push(r);
    emitted.add(r);
    const guests = r.assetId ? (guestsByHost.get(r.assetId) ?? []) : [];
    for (const g of guests) {
      orderedRows.push(g);
      emitted.add(g);
    }
  }
  for (const r of combined) {
    if (!emitted.has(r)) {
      orderedRows.push(r);
    }
  }

  return orderedRows;
}

export function renderInventorySection(snap: HomeInfraStoredSnapshot, state: HomeInfraPageState): string {
  const allInventory = buildInventoryRows(snap, state.expandedGroups);
  const filteredInventory = allInventory.filter((row) => {
    if (!state.showFriendDevices && row.managedFriend) return false;
    if (state.domainFilter !== "all") {
      return row.domains ? row.domains.includes(state.domainFilter) : row.domain === state.domainFilter;
    }
    return true;
  });

  const visibleHostAssetIds = new Set(filteredInventory.filter((r) => r.entityKind === "host" && r.assetId).map((r) => r.assetId!));

  const filterPills: Array<{ id: InventoryDomainFilter; label: string }> = [
    { id: "all", label: `全部 (${allInventory.filter((r) => state.showFriendDevices || !r.managedFriend).length})` },
    { id: "network", label: "网络与站点" },
    { id: "compute", label: "算力与虚拟化" },
    { id: "storage", label: "存储与 NAS" },
    { id: "power", label: "电源保护" },
  ];

  const renderEntityBadge = (r: InventoryRow): string => {
    if (r.entityKind === "host") {
      return `<span class="inv-kind-pill inv-kind-host">物理宿主机${r.childCount ? ` · ${r.childCount} 负载` : ""}</span>`;
    }
    if (r.entityKind === "vm") {
      return `<span class="inv-kind-pill inv-kind-vm">${esc(r.guestTag ?? "VM")}</span>`;
    }
    if (r.entityKind === "lxc") {
      return `<span class="inv-kind-pill inv-kind-lxc">${esc(r.guestTag ?? "LXC")}</span>`;
    }
    return `<span class="inv-kind-pill inv-kind-physical">物理设备</span>`;
  };

  const inventoryRowsHtml =
    filteredInventory.length > 0
      ? filteredInventory
          .map((r) => {
            const isNestedGuest = Boolean(r.parentAssetId) && visibleHostAssetIds.has(r.parentAssetId!);
            const rowCls = [
              "inventory-row",
              r.entityKind === "host" ? "inv-row-host" : "",
              isNestedGuest ? "inv-row-guest" : "",
            ]
              .filter(Boolean)
              .join(" ");
            return `
          <tr class="${rowCls}" data-jump-tab="${esc(r.targetTab)}" data-jump-node="${esc(r.targetNodeId)}" tabindex="0" title="点击在上方拓扑图中定位此节点">
            <th scope="row">
              <div class="inv-name-cell">
                ${isNestedGuest ? `<span class="inv-tree-branch" aria-hidden="true">└</span>` : ""}
                <span class="status-dot status-${esc(r.state)}"></span>
                <div style="min-width:0">
                  <div class="inv-name-line">
                    <span>${esc(r.name)}</span>
                    ${renderEntityBadge(r)}
                  </div>
                  <div class="resource-id-sub mono">${r.assetId ? `<span class="inv-asset-id">${esc(r.assetId)}</span> · ` : ""}${esc(r.modelOrRole)}${!isNestedGuest && r.parentAssetId ? ` · 宿主 ${esc(r.parentAssetId)}` : ""}</div>
                </div>
              </div>
            </th>
            <td data-label="站点 / 分域">${esc(r.siteLabel)} · ${esc(r.domainLabel)}</td>
            <td data-label="内网 IP" class="mono">${esc(r.ip)}</td>
            <td data-label="状态"><span class="badge ${r.managedFriend ? "badge-neutral" : badgeClassForState(r.state)}">${esc(r.statusText)}</span></td>
            <td data-label="摘要">${esc(r.summary)}</td>
          </tr>`;
          })
          .join("")
      : `<tr><td colspan="5" style="text-align:center;color:var(--text-muted)">当前筛选条件下无设备条目</td></tr>`;

  return `
    <section class="section-card" aria-label="分类设备与资产台账">
      <div class="inv-header">
        <div>
          <h2>分类设备台账</h2>
          <p class="region-subtitle">物理设备、虚拟化宿主机与虚机 / LXC 容器层级台账（点击任意行可在上方拓扑图高亮定位）</p>
        </div>
        <div class="inv-controls">
          <div class="inv-filters" role="group" aria-label="设备分域筛选">
            ${filterPills
              .map(
                (p) =>
                  `<button type="button" class="btn btn-sm ${state.domainFilter === p.id ? "btn-toggle-active" : ""}" data-domain-filter="${p.id}">${esc(p.label)}</button>`,
              )
              .join("")}
          </div>
          <label class="check-field" style="font-size:0.8rem">
            <input type="checkbox" id="toggle-friend-devices" ${state.showFriendDevices ? "checked" : ""} /> 显示外部站点
          </label>
        </div>
      </div>
      <div class="table-wrapper" tabindex="0">
        <table class="billing-table home-inventory-table">
          <thead>
            <tr>
              <th>资产名称与编码</th>
              <th>站点与分域</th>
              <th>内网地址</th>
              <th>实时状态</th>
              <th>核心参数</th>
            </tr>
          </thead>
          <tbody>${inventoryRowsHtml}</tbody>
        </table>
      </div>
    </section>
  `;
}

function fmtUptime(seconds: number | null | undefined): string {
  if (typeof seconds !== "number" || seconds <= 0) return "";
  const days = Math.floor(seconds / 86400);
  const hrs = Math.floor((seconds % 86400) / 3600);
  return days > 0 ? `${days}天 ${hrs}小时` : `${hrs}小时`;
}

function resolvePveHostCanonical(host: HomeInfraPveHostVitals): { name: string; model: string } {
  const cfg = HOME_TOPOLOGY_CONFIG;
  if (host.nodeId === cfg.r76s1.id || host.id === cfg.r76s1.assetId) {
    return { name: cfg.r76s1.defaultName, model: cfg.r76s1.defaultModel };
  }
  if (host.nodeId === cfg.r76s2.id || host.id === cfg.r76s2.assetId) {
    return { name: cfg.r76s2.defaultName, model: cfg.r76s2.defaultModel };
  }
  return { name: host.displayName, model: "" };
}

function renderPveHostCard(host: HomeInfraPveHostVitals): string {
  const canonHost = resolvePveHostCanonical(host);
  const hasMem = host.memTotalMib > 0;
  const memUsed = hasMem ? Math.max(0, host.memTotalMib - host.memAvailMib) : 0;
  const memPct = hasMem ? Math.round((memUsed / host.memTotalMib) * 100) : 0;
  const hasDisk = host.diskUsedPct > 0 || hasMem;
  const uptimeStr = fmtUptime(host.uptimeSec);

  const statBits = [
    typeof host.cpuPct === "number" ? `CPU ${host.cpuPct.toFixed(1)}%` : null,
    typeof host.tempC === "number" ? `${host.tempC.toFixed(1)}°C` : null,
    hasMem ? `1m 负载 ${host.load1.toFixed(2)}` : null,
    uptimeStr ? `已运行 ${uptimeStr}` : null,
  ].filter(Boolean);

  const guestsHtml =
    host.guests && host.guests.length > 0
      ? `<div class="pve-host-guests">${host.guests
          .map(
            (g) =>
              `<span class="badge ${g.status === "running" ? "badge-ok" : g.status === "unknown" ? "badge-neutral" : "badge-bad"} mono">${esc(g.vmid)} ${esc(g.name)} · ${esc(guestStatusLabel(g.status))}</span>`,
          )
          .join("")}</div>`
      : "";

  const metersHtml = hasMem
    ? `
      <div class="collector-meters">
        <div class="collector-meter-item">
          <div class="collector-meter-label"><span>内存占用</span><span class="mono">${Math.round(memUsed)} / ${Math.round(host.memTotalMib)} MiB (${memPct}%)</span></div>
          <div class="budget-meter"><div class="budget-meter-fill ${memPct >= 88 ? "warn" : ""}" style="width:${memPct}%"></div></div>
        </div>
        ${
          hasDisk
            ? `<div class="collector-meter-item">
                <div class="collector-meter-label"><span>根分区占用</span><span class="mono">${host.diskUsedPct.toFixed(1)}%</span></div>
                <div class="budget-meter"><div class="budget-meter-fill ${host.diskUsedPct >= 85 ? "warn" : ""}" style="width:${Math.min(100, host.diskUsedPct)}%"></div></div>
              </div>`
            : ""
        }
      </div>`
    : `<p class="home-empty-hint">已通过 HTTPS 探活在线；在 <code>/etc/opl-home-telemetry.env</code> 配置只读 <code>PVE_R76S1_API_TOKEN</code> 后将自动展现内存与根磁盘指标。</p>`;

  return `
    <div class="pve-host-card" data-jump-tab="home" data-jump-node="${esc(host.nodeId)}" tabindex="0" role="button">
      <div class="pve-host-card-head">
        <div>
          <div class="pve-host-title-row">
            <span class="status-dot status-${esc(host.state)}"></span>
            <strong>${esc(canonHost.name)}</strong>
            ${host.isCollector ? `<span class="badge badge-neutral">主采集节点</span>` : ""}
          </div>
          <div class="resource-id-sub mono">${esc(host.id)}${canonHost.model ? ` · ${esc(canonHost.model)}` : ""} · ${esc(host.hostName)} · ${esc(host.ip)}</div>
        </div>
        <span class="badge ${badgeClassForState(host.state)}">${esc(infraStateLabel(host.state))}</span>
      </div>
      ${statBits.length > 0 ? `<div class="pve-host-stats mono">${statBits.map((b) => `<span>${esc(b!)}</span>`).join("")}</div>` : ""}
      ${metersHtml}
      ${guestsHtml}
    </div>
  `;
}

export function renderBackupsSection(snap: HomeInfraStoredSnapshot): string {
  const backupsOk = snap.backups.filter((b) => b.ok).length;
  const cardsHtml =
    snap.backups.length > 0
      ? snap.backups
          .map(
            (b) => `
        <article class="home-backup-card">
          <div class="home-backup-card-head">
            <div class="inv-name-cell">
              <span class="status-dot status-${b.ok ? "operational" : "degraded"}"></span>
              <strong>${esc(b.name)}</strong>
            </div>
            <span class="badge ${b.ok ? "badge-ok" : "badge-warn"}">${b.ok ? "正常" : "需关注"}${typeof b.ageHours === "number" ? ` · ${b.ageHours.toFixed(1)}h 前` : ""}</span>
          </div>
          <div class="home-backup-meta">${esc(b.detail)}</div>
          ${b.latestFile || b.sizeBytes ? `<div class="home-backup-file mono">${esc(b.latestFile ?? "")}${b.sizeBytes ? ` (${fmtBytes(b.sizeBytes)})` : ""}</div>` : ""}
        </article>`,
          )
          .join("")
      : `<p class="home-empty-hint">暂无备份任务记录</p>`;

  return `
    <section class="section-card home-backups-section" aria-label="异机备份与快照">
      <div class="subpack-header" style="padding:0;border:0;background:transparent;margin-bottom:12px">
        <div class="subpack-title">
          <h2 style="margin:0">异机备份与快照</h2>
          <span class="badge ${backupsOk === snap.backups.length ? "badge-ok" : "badge-warn"}">${backupsOk}/${snap.backups.length} 正常</span>
        </div>
        <span class="mono" style="font-size:0.75rem;color:var(--text-muted)">UNAS Pro 4 · NFS / Hyper Backup</span>
      </div>
      <div class="home-backup-grid">${cardsHtml}</div>
    </section>
  `;
}

export function renderOpsSplitSection(
  hi: HomeInfraView,
  snap: HomeInfraStoredSnapshot,
  generatedAt: string,
  buildDateSeriesFn: (days: number, endIso: string) => string[],
): string {
  let pveHostsHtml = "";
  if (snap.pveHosts && snap.pveHosts.length > 0) {
    pveHostsHtml = `
      <div class="collector-vitals" style="margin-top:0;padding-top:0;border-top:0">
        <div class="pve-hosts-grid">
          ${snap.pveHosts.map(renderPveHostCard).join("")}
        </div>
      </div>`;
  } else if (snap.collector) {
    const collectorMemPct =
      snap.collector.memTotalMib > 0
        ? Math.round(((snap.collector.memTotalMib - snap.collector.memAvailMib) / snap.collector.memTotalMib) * 100)
        : 0;
    pveHostsHtml = `
      <div class="collector-vitals" style="margin-top:0;padding-top:0;border-top:0">
        <div class="collector-vitals-head">
          <strong>${esc(snap.collectorHost)}</strong>
          <span class="mono">${snap.collector.tempC ? `${snap.collector.tempC.toFixed(1)}°C · ` : ""}负载 ${snap.collector.load1.toFixed(2)} / ${snap.collector.load5.toFixed(2)} / ${snap.collector.load15.toFixed(2)}</span>
        </div>
        <div class="collector-meters">
          <div class="collector-meter-item">
            <div class="collector-meter-label"><span>内存占用 (${collectorMemPct}%)</span><span class="mono">${Math.round(snap.collector.memTotalMib - snap.collector.memAvailMib)} / ${Math.round(snap.collector.memTotalMib)} MiB</span></div>
            <div class="budget-meter"><div class="budget-meter-fill ${collectorMemPct >= 88 ? "warn" : ""}" style="width:${collectorMemPct}%"></div></div>
          </div>
          <div class="collector-meter-item">
            <div class="collector-meter-label"><span>根分区占用 (${snap.collector.diskUsedPct.toFixed(1)}%)</span><span class="mono">${snap.collector.diskUsedPct.toFixed(1)}%</span></div>
            <div class="budget-meter"><div class="budget-meter-fill ${snap.collector.diskUsedPct >= 85 ? "warn" : ""}" style="width:${Math.min(100, snap.collector.diskUsedPct)}%"></div></div>
          </div>
        </div>
      </div>`;
  }

  const dates30 = buildDateSeriesFn(30, generatedAt || snap.receivedAt);
  const histMap = new Map(hi.history.map((h) => [h.dayUtc, h]));
  const barCells = dates30
    .map((day, idx) => {
      const h = histMap.get(day);
      let st: HealthState = "unknown";
      if (h && h.totalTicks > 0) {
        if (h.offlineTicks > 0 && h.offlineTicks / h.totalTicks >= 0.05) st = "outage";
        else if (h.offlineTicks > 0 || h.degradedTicks > 0) st = "degraded";
        else if (h.okTicks > 0) st = "operational";
      }
      return `<button type="button" class="bar-cell" data-home-day="${esc(day)}" data-day-idx="${idx}" data-state="${st}" aria-label="${esc(day)} (UTC) ${esc(infraStateLabel(st))}"></button>`;
    })
    .join("");

  const deadmanStatusBadge =
    hi.deadman.status === "stale"
      ? `<span class="badge badge-bad">已触发失联告警</span>`
      : hi.deadman.status === "ok"
        ? `<span class="badge badge-ok">在线守护中</span>`
        : `<span class="badge badge-neutral">初始化中</span>`;

  const eventRows = hi.deadman.recentEvents
    .map(
      (ev) => `
      <div class="mini-item">
        <div style="min-width:0">
          <strong>${esc(ev.summary)}</strong>
          <div class="resource-id-sub">${esc(fmtLocalTime(ev.at))} · ${esc(ev.detail)}</div>
        </div>
        ${deliveryStatusBadge(ev.status)}
      </div>`,
    )
    .join("");

  const healthyHosts = snap.pveHosts ? snap.pveHosts.filter((h) => h.ok).length : 0;
  const hostBadge =
    snap.pveHosts && snap.pveHosts.length > 0
      ? `<span class="badge ${healthyHosts === snap.pveHosts.length ? "badge-ok" : "badge-warn"}">${healthyHosts}/${snap.pveHosts.length} 正常</span>`
      : "";

  return `
    <div class="home-ops-split">
      <section class="section-card">
        <div class="subpack-header" style="padding:0;border:0;background:transparent;margin-bottom:10px">
          <h2 style="margin:0">家庭双 PVE 宿主机健康</h2>
          ${hostBadge}
        </div>
        ${pveHostsHtml}
      </section>
      <section class="section-card">
        <div class="subpack-header" style="padding:0;border:0;background:transparent;margin-bottom:10px">
          <h2 style="margin:0">失联看门狗与 30 天心跳</h2>
          ${deadmanStatusBadge}
        </div>
        <div class="bars-wrap" style="--bar-count:30">${barCells}</div>
        <div class="bars-legend">
          <span>30 天前</span>
          <span>连续 ${hi.staleThresholdMinutes} 分钟无心跳自动告警</span>
          <span>今天 (UTC)</span>
        </div>
        <div class="home-details-stack" style="margin-top:14px">
          ${eventRows || `<div class="mini-item"><span>近期无失联告警触发记录</span></div>`}
        </div>
      </section>
    </div>
  `;
}
