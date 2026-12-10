import type {
  HealthState,
  HomeInfraLocalNode,
  HomeInfraSiteDevice,
  HomeInfraSiteSummary,
  HomeInfraStoredSnapshot,
  PrivateTopologyOverride,
} from "../../src/types.ts";
import { fmtLocalTime } from "../shared/format.ts";
import {
  aggregateDeviceGroupState,
  buildDeviceNodeMetrics,
  combineWorstState,
  deviceStatusToHealth,
  findUniFiDevice,
  isGatewayDevice,
  layoutTreeGraph,
  layoutVerticalBlueprint,
  nodeMetricsFromRecord,
  type TopoColumn,
  type TopoEdge,
  type TopoGraph,
  type TopoMetric,
  type TopoNode,
  type TopoOrientation,
  type TreeNodeSpec,
  type VerticalBlueprintSpec,
  type VerticalChildBranch,
  type VerticalColumnSpec,
} from "./layout.ts";
import {
  HOME_MULTI_SITE_CORE_SHORTNAMES,
  type HomeTopologyConfigShape,
  type ResolvedTenantTopology,
  resolveEffectiveTopology,
} from "./topology-config.ts";

export interface BuildHomeTopologyOptions {
  expandAllAps?: boolean;
  expandedGroups?: ReadonlySet<string>;
  orientation?: TopoOrientation;
}

export interface BuildSingleSiteTopologyOptions {
  orientation?: TopoOrientation;
  topologyConfig?: PrivateTopologyOverride;
}

function statusBadgeText(opts: {
  latencyMs?: number;
  state?: HealthState;
  status?: string;
  managedFriend?: boolean;
}): string | undefined {
  if (opts.managedFriend) return opts.status?.toLowerCase() === "offline" ? "离线" : "观测";
  if (typeof opts.latencyMs === "number" && opts.latencyMs > 0) {
    return `${Math.round(opts.latencyMs)}ms`;
  }
  if (opts.state === "outage" || opts.status?.toLowerCase() === "offline") return "离线";
  if (opts.state === "degraded") return "波动";
  if (opts.state === "operational" || opts.status?.toLowerCase() === "online") return "在线";
  return undefined;
}

const HOME_COLUMNS_HORIZ: TopoColumn[] = [
  { col: 0, code: "01", label: "广域网接入" },
  { col: 1, code: "02", label: "虚拟化宿主 #1" },
  { col: 2, code: "03", label: "核心网关中枢", focal: true },
  { col: 3, code: "04", label: "交换 · 存储 · 算力" },
  { col: 4, code: "05", label: "无线 · 备电 · 服务" },
  { col: 5, code: "06", label: "无线 Mesh" },
];

const MULTI_SITE_COLUMNS: TopoColumn[] = [
  { col: 0, code: "01", label: "多站点控制平面", focal: true },
  { col: 1, code: "02", label: "站点核心网关" },
  { col: 2, code: "03", label: "交换与节点集群" },
  { col: 3, code: "04", label: "无线 Mesh" },
];

const SINGLE_SITE_COLUMNS: TopoColumn[] = [
  { col: 0, code: "01", label: "广域网接入" },
  { col: 1, code: "02", label: "站点核心网关", focal: true },
  { col: 2, code: "03", label: "下游接入设备" },
  { col: 3, code: "04", label: "无线 Mesh" },
];

interface HomeDeviceBuckets {
  homeSite?: HomeInfraSiteSummary;
  swPoeDev?: HomeInfraSiteDevice;
  swLiyixueDev?: HomeInfraSiteDevice;
  apCeilingDev?: HomeInfraSiteDevice;
  upsDev?: HomeInfraSiteDevice;
  rpsDev?: HomeInfraSiteDevice;
  meshGuestDev?: HomeInfraSiteDevice;
  meshLivingDev?: HomeInfraSiteDevice;
  cameraDev?: HomeInfraSiteDevice;
  wired2703Aps: HomeInfraSiteDevice[];
  wired2603Aps: HomeInfraSiteDevice[];
  remainingDevs: HomeInfraSiteDevice[];
}

function extractHomeDeviceBuckets(
  snap: HomeInfraStoredSnapshot,
  resolved: ResolvedTenantTopology,
): HomeDeviceBuckets {
  const homeSite =
    snap.sites.find((s) => !s.managedFriend && s.name.toLowerCase().includes("home")) ??
    snap.sites.find((s) => !s.managedFriend);

  const siteDevs = homeSite?.devices ?? [];
  const usedDevKeys = new Set<string>();
  const devKey = (d: HomeInfraSiteDevice) => `${d.shortname}|${d.name}|${d.ip ?? ""}`;
  const takeDev = (matcher: (d: HomeInfraSiteDevice) => boolean): HomeInfraSiteDevice | undefined => {
    const found = findUniFiDevice(siteDevs, (d) => !usedDevKeys.has(devKey(d)) && matcher(d));
    if (found) usedDevKeys.add(devKey(found));
    return found;
  };
  const takeAllDevs = (matcher: (d: HomeInfraSiteDevice) => boolean): HomeInfraSiteDevice[] => {
    const matches = siteDevs.filter((d) => !usedDevKeys.has(devKey(d)) && matcher(d));
    for (const m of matches) usedDevKeys.add(devKey(m));
    return matches;
  };

  if (homeSite) {
    takeDev((d) => isGatewayDevice(homeSite, d));
  }

  return {
    homeSite,
    swPoeDev: takeDev((d) => resolved.matchHomeDeviceRole(d) === "sw-poe"),
    swLiyixueDev: takeDev((d) => resolved.matchHomeDeviceRole(d) === "sw-liyixue"),
    apCeilingDev: takeDev((d) => resolved.matchHomeDeviceRole(d) === "ap-ceiling"),
    upsDev: takeDev((d) => resolved.matchHomeDeviceRole(d) === "ups"),
    rpsDev: takeDev((d) => resolved.matchHomeDeviceRole(d) === "rps"),
    meshGuestDev: takeDev((d) => resolved.matchHomeDeviceRole(d) === "mesh-guest"),
    meshLivingDev: takeDev((d) => resolved.matchHomeDeviceRole(d) === "mesh-living"),
    cameraDev: takeDev((d) => resolved.matchHomeDeviceRole(d) === "camera"),
    wired2703Aps: takeAllDevs(
      (d) =>
        resolved.matchHomeDeviceRole(d) === "ap-2703" ||
        Boolean(resolved.apGroupPrefixes.wiredA && d.name.startsWith(resolved.apGroupPrefixes.wiredA)),
    ),
    wired2603Aps: takeAllDevs(
      (d) =>
        resolved.matchHomeDeviceRole(d) === "ap-2603" ||
        Boolean(resolved.apGroupPrefixes.wiredB && d.name.startsWith(resolved.apGroupPrefixes.wiredB)),
    ),
    remainingDevs: takeAllDevs(() => true),
  };
}

export function countExpandableHomeAps(snap: HomeInfraStoredSnapshot): number {
  const resolved = resolveEffectiveTopology(snap.topologyConfig);
  const { wired2703Aps, wired2603Aps } = extractHomeDeviceBuckets(snap, resolved);
  return wired2703Aps.length + wired2603Aps.length;
}

type NodeWithoutBox = Omit<TopoNode, "x" | "y" | "w" | "h">;

function buildApGroupOrExpandedNodes(
  aps: HomeInfraSiteDevice[],
  groupCfg: HomeTopologyConfigShape["apGroups"][keyof HomeTopologyConfigShape["apGroups"]],
  isExpanded: boolean,
  resolved: ResolvedTenantTopology,
): Array<{ node: NodeWithoutBox; edgeLabel: string }> {
  if (aps.length === 0) return [];
  if (isExpanded) {
    return aps.map((d) => {
      const reg = resolved.resolveHomeApRegistry(d);
      const state = deviceStatusToHealth(d.status);
      const shortModel = d.model.replace("U6 Enterprise IW", "U6 Ent IW");
      return {
        edgeLabel: groupCfg.edgeLabel,
        node: {
          id: `ap:${d.name}`,
          assetId: reg.assetId,
          label: reg.displayName,
          sublabel: shortModel,
          detailLine: d.ip || undefined,
          kind: "ap",
          state,
          ip: d.ip,
          model: d.model,
          version: d.version,
          uplinkLabel: reg.uplinkLabel,
          roleBadge: reg.roleBadge,
          badgeText: statusBadgeText({ state, status: d.status }),
          summary: reg.summary,
          metrics: buildDeviceNodeMetrics(d),
          expandGroupId: groupCfg.id,
          isExpanded: true,
        },
      };
    });
  }

  const onlineCount = aps.filter((d) => d.status.toLowerCase() === "online").length;
  return [
    {
      edgeLabel: groupCfg.edgeLabel,
      node: {
        id: groupCfg.id,
        assetId: groupCfg.assetId,
        label: groupCfg.label,
        sublabel: groupCfg.modelHint,
        detailLine: `${onlineCount}/${aps.length} 在线`,
        kind: "ap-group",
        state: aggregateDeviceGroupState(aps),
        uplinkLabel: groupCfg.uplinkLabel,
        roleBadge: groupCfg.roleBadge,
        badgeText: `${onlineCount}/${aps.length}`,
        summary: groupCfg.summary,
        metrics: [{ label: "在线占比", value: `${onlineCount}/${aps.length}` }, groupCfg.extraMetric],
        children: aps.map((d) => {
          const reg = resolved.resolveHomeApRegistry(d);
          return { ...d, name: reg.displayName };
        }),
        expandGroupId: groupCfg.id,
        isExpanded: false,
      },
    },
  ];
}

function mapCategoryToNodeKind(cat: HomeInfraLocalNode["category"]): TopoNode["kind"] {
  if (cat === "pve") return "pve";
  if (cat === "nas") return "nas";
  if (cat === "router") return "router";
  if (cat === "gateway") return "gateway";
  if (cat === "power") return "power";
  return "service";
}

function buildDynamicGenericHomeGraph(
  snap: HomeInfraStoredSnapshot,
  orientation: TopoOrientation,
  resolved: ResolvedTenantTopology,
): TopoGraph {
  const primarySite = snap.sites.find((s) => !s.managedFriend) ?? snap.sites[0];
  const gwLocal = snap.localNodes.find((n) => n.category === "gateway");
  const routerLocal = snap.localNodes.find((n) => n.category === "router");
  const otherLocals = snap.localNodes.filter((n) => n !== gwLocal && n !== routerLocal);
  const siteDevs = (primarySite?.devices ?? []).filter((d) =>
    primarySite ? !isGatewayDevice(primarySite, d) : true,
  );

  const siteLabel = primarySite ? resolved.resolveSiteDisplayName(primarySite.name) : "私有主站点";
  const gwId = gwLocal?.id ?? (primarySite ? `site:${primarySite.id}` : "home-gateway");
  const gwState: HealthState =
    gwLocal?.state ?? (primarySite ? (primarySite.connected ? primarySite.state : "outage") : "operational");
  const wanLatText = typeof snap.wan?.latencyMs === "number" ? `${snap.wan.latencyMs.toFixed(1)}ms` : undefined;

  const wanNode: NodeWithoutBox = {
    id: "home-wan",
    assetId: "wan-01",
    label: snap.wan?.ispName ? `${snap.wan.ispName} WAN` : "广域网出口 (WAN)",
    sublabel: snap.wan?.source || "Primary Uplink",
    detailLine: [
      wanLatText,
      typeof snap.wan?.clients === "number" ? `${snap.wan.clients} 终端` : null,
    ]
      .filter(Boolean)
      .join(" · ") || undefined,
    kind: "internet",
    state: gwState,
    roleBadge: "ACCESS · WAN",
    badgeText: wanLatText ?? statusBadgeText({ state: gwState }),
    summary: "主站点广域网边界与实时链路探针。",
  };

  const gwNode: NodeWithoutBox = {
    id: gwId,
    assetId: gwLocal?.id ?? "gw-01",
    label: gwLocal?.name ?? primarySite?.name ?? "核心安全网关",
    sublabel: primarySite?.model ?? "Core Gateway",
    detailLine: gwLocal?.ip || primarySite?.wanSummary || undefined,
    kind: "gateway",
    state: gwState,
    focal: true,
    ip: gwLocal?.ip,
    model: primarySite?.model,
    version: primarySite?.version,
    roleBadge: "CORE · GATEWAY",
    badgeText: primarySite ? `${primarySite.deviceOnline}/${primarySite.deviceTotal}` : statusBadgeText({ state: gwState }),
    summary: gwLocal?.summary || primarySite?.wanSummary || `${siteLabel} 核心网关。`,
    metrics: gwLocal?.metrics ? nodeMetricsFromRecord(gwLocal.metrics) : [],
  };

  const columns: VerticalColumnSpec[] = [];
  for (const n of otherLocals) {
    columns.push({
      primaryEdgeLabel: n.category.toUpperCase(),
      primaryEdgeStyle: "solid",
      primary: {
        id: n.id,
        assetId: n.id,
        label: n.name,
        sublabel: n.category.toUpperCase(),
        detailLine: `${n.ip}${typeof n.latencyMs === "number" ? ` · ${n.latencyMs}ms` : ""}`,
        kind: mapCategoryToNodeKind(n.category),
        state: n.state,
        ip: n.ip,
        latencyMs: n.latencyMs,
        roleBadge: `LOCAL · ${n.category.toUpperCase()}`,
        badgeText: statusBadgeText({ latencyMs: n.latencyMs, state: n.state }),
        summary: n.summary,
        metrics: nodeMetricsFromRecord(n.metrics),
      },
    });
  }
  for (const dev of siteDevs) {
    const st = deviceStatusToHealth(dev.status);
    columns.push({
      primaryEdgeLabel: "LAN",
      primaryEdgeStyle: "solid",
      primary: {
        id: `dev:${dev.name}`,
        assetId: dev.shortname.toLowerCase(),
        label: dev.name,
        sublabel: dev.model,
        detailLine: dev.ip || undefined,
        kind: "ap",
        state: st,
        ip: dev.ip,
        model: dev.model,
        version: dev.version,
        roleBadge: "ACCESS · DEVICE",
        badgeText: statusBadgeText({ state: st, status: dev.status }),
        summary: `${dev.model} 接入设备`,
        metrics: buildDeviceNodeMetrics(dev),
      },
    });
  }
  if (columns.length === 0) {
    columns.push({
      primaryEdgeLabel: "Collector",
      primaryEdgeStyle: "solid",
      primary: {
        id: "collector-host",
        assetId: "collector-01",
        label: snap.collectorHost,
        sublabel: "Telemetry Agent",
        kind: "service",
        state: "operational",
        roleBadge: "OPS · COLLECTOR",
        badgeText: "在线",
        summary: "私有空间遥测上报节点。",
      },
    });
  }

  if (orientation === "vertical") {
    return layoutVerticalBlueprint({
      viewId: "home",
      frameTitle: `SYSTEM TOPOLOGY · ${siteLabel}`,
      title: `${siteLabel} 实时拓扑（纵向）`,
      subtitle: `采集节点 ${snap.collectorHost} · 本地节点 ${snap.localNodes.length} 台`,
      caption: `${siteLabel} · 自动发现拓扑视图`,
      defaultSelectedId: gwId,
      wanNode,
      tier2Nodes: routerLocal
        ? [
            {
              edgeLabel: "Router",
              edgeStyle: "solid",
              node: {
                id: routerLocal.id,
                assetId: routerLocal.id,
                label: routerLocal.name,
                sublabel: "Border Router",
                detailLine: routerLocal.ip,
                kind: "router",
                state: routerLocal.state,
                ip: routerLocal.ip,
                roleBadge: "EDGE · ROUTER",
                badgeText: statusBadgeText({ latencyMs: routerLocal.latencyMs, state: routerLocal.state }),
                summary: routerLocal.summary,
                metrics: nodeMetricsFromRecord(routerLocal.metrics),
              },
            },
          ]
        : [],
      tier2ToGatewayEdge: { label: "WAN", style: "solid", state: gwState },
      gatewayNode: gwNode,
      tierLabels: {
        t1: "广域网接入边界 (WAN)",
        t2: routerLocal ? "边界路由层" : undefined,
        t3: "核心安全网关",
        t4: "内网算力 · 存储 · 接入设备",
      },
      columns,
    });
  }

  const rootTree: TreeNodeSpec = {
    id: "home-wan",
    col: 0,
    node: wanNode,
    children: [
      {
        id: gwId,
        col: 1,
        edgeLabel: "WAN",
        edgeStyle: "solid",
        node: gwNode,
        children: columns.map((c) => ({
          id: c.primary.id,
          col: 2,
          edgeLabel: c.primaryEdgeLabel,
          edgeStyle: c.primaryEdgeStyle,
          node: c.primary,
        })),
      },
    ],
  };

  return layoutTreeGraph(
    "home",
    `${siteLabel} 实时拓扑（横向）`,
    `采集节点 ${snap.collectorHost} · 本地节点 ${snap.localNodes.length} 台`,
    [rootTree],
    [],
    84,
    gwId,
    {
      frameTitle: `SYSTEM TOPOLOGY · ${siteLabel}`,
      caption: `${siteLabel} · 自动发现拓扑视图`,
      columns: SINGLE_SITE_COLUMNS,
    },
  );
}

export function buildHomeTopologyGraph(
  snap: HomeInfraStoredSnapshot,
  options: BuildHomeTopologyOptions = {},
): TopoGraph {
  const resolved = resolveEffectiveTopology(snap.topologyConfig);
  const cfg = resolved.home;
  const orientation: TopoOrientation = options.orientation ?? "vertical";

  const knownStarterIds = new Set<string>([
    cfg.gateway.id,
    cfg.r76s1.id,
    cfg.router.id,
    cfg.r76s2.id,
    cfg.unas.id,
    cfg.rs422.id,
  ]);
  const matchesBlueprintIds = snap.localNodes.some((n) => knownStarterIds.has(n.id));
  if (!resolved.hasCustomHomeBlueprint && !matchesBlueprintIds) {
    return buildDynamicGenericHomeGraph(snap, orientation, resolved);
  }

  const expandSet = options.expandedGroups ?? new Set<string>();
  const expandAll = Boolean(options.expandAllAps);
  const expand2703 = expandAll || expandSet.has(cfg.apGroups.wired2703.id);
  const expand2603 = expandAll || expandSet.has(cfg.apGroups.wired2603.id);

  const localMap = new Map<string, HomeInfraLocalNode>();
  for (const node of snap.localNodes) {
    localMap.set(node.id, node);
  }

  const {
    homeSite,
    swPoeDev,
    swLiyixueDev,
    apCeilingDev,
    upsDev,
    rpsDev,
    meshGuestDev,
    meshLivingDev,
    cameraDev,
    wired2703Aps,
    wired2603Aps,
    remainingDevs,
  } = extractHomeDeviceBuckets(snap, resolved);

  const homeDisplayName = resolved.resolveSiteDisplayName(homeSite?.name ?? "home");

  const gwNode = localMap.get(cfg.gateway.id);
  const r76s1Node = localMap.get(cfg.r76s1.id);
  const routerNode = localMap.get(cfg.router.id);
  const r76s2Node = localMap.get(cfg.r76s2.id);
  const unasNode = localMap.get(cfg.unas.id);
  const rs422Node = localMap.get(cfg.rs422.id);
  const haosNode = localMap.get(cfg.haos.id);
  const scryptedNode = localMap.get(cfg.scrypted.id);
  const upsNode = localMap.get(cfg.ups.id);
  const rpsNode = localMap.get(cfg.rps.id);

  const wanLatText = typeof snap.wan?.latencyMs === "number" ? `${snap.wan.latencyMs.toFixed(1)}ms` : null;
  const wanClientsText = typeof snap.wan?.clients === "number" ? `${snap.wan.clients} 终端` : null;
  const wanDown = typeof snap.wan?.downloadMbps === "number" && snap.wan.downloadMbps > 0 ? snap.wan.downloadMbps : null;
  const wanUp = typeof snap.wan?.uploadMbps === "number" && snap.wan.uploadMbps > 0 ? snap.wan.uploadMbps : null;
  const wanSubParts = [
    wanLatText,
    wanClientsText,
    wanDown && wanUp ? `${wanDown.toFixed(0)}/${wanUp.toFixed(0)}M` : null,
  ].filter(Boolean);
  const wanState: HealthState =
    gwNode?.state ?? (homeSite ? (homeSite.connected ? "operational" : "outage") : "unknown");

  const wanMetrics: TopoMetric[] = [];
  if (wanLatText) wanMetrics.push({ label: "外网延迟", value: wanLatText });
  if (wanClientsText) wanMetrics.push({ label: "活跃终端", value: wanClientsText });
  if (wanDown !== null) wanMetrics.push({ label: "实时下行", value: `${wanDown.toFixed(1)} Mbps` });
  if (wanUp !== null) wanMetrics.push({ label: "实时上行", value: `${wanUp.toFixed(1)} Mbps` });
  if (snap.wan?.ispName) wanMetrics.push({ label: "宽带运营商", value: snap.wan.ispName });
  if (typeof snap.wan?.uptimePct === "number") {
    wanMetrics.push({ label: "WAN 在线率", value: `${snap.wan.uptimePct.toFixed(2)}%` });
  }
  if (typeof snap.wan?.packetLossPct === "number") {
    wanMetrics.push({ label: "WAN 丢包率", value: `${snap.wan.packetLossPct.toFixed(2)}%` });
  }
  if (typeof snap.wan?.speedtestDownMbps === "number" && typeof snap.wan?.speedtestUpMbps === "number") {
    wanMetrics.push({
      label: "UniFi 测速峰值",
      value: `↓${snap.wan.speedtestDownMbps.toFixed(0)} / ↑${snap.wan.speedtestUpMbps.toFixed(0)} Mbps`,
    });
    if (snap.wan.speedtestAt) {
      wanMetrics.push({ label: "最近测速时间", value: fmtLocalTime(snap.wan.speedtestAt) });
    }
  }
  if (snap.wan?.source) wanMetrics.push({ label: "采样源", value: snap.wan.source });

  const gwState: HealthState = gwNode?.state ?? (homeSite?.connected ? "operational" : "outage");

  const wanTopoNode: NodeWithoutBox = {
    id: cfg.wan.id,
    assetId: cfg.wan.assetId,
    label: cfg.wan.label,
    sublabel: cfg.wan.ip,
    detailLine: wanSubParts.join(" · ") || cfg.wan.defaultSublabel,
    kind: "internet",
    state: wanState,
    ip: cfg.wan.ip,
    model: cfg.wan.model,
    uplinkLabel: cfg.wan.uplinkLabel,
    roleBadge: cfg.wan.roleBadge,
    badgeText: wanLatText ?? statusBadgeText({ state: wanState }),
    summary: cfg.wan.summary,
    metrics: wanMetrics,
  };

  const hv1TopoNode: NodeWithoutBox = {
    id: cfg.r76s1.id,
    assetId: cfg.r76s1.assetId,
    label: cfg.r76s1.defaultName,
    sublabel: cfg.r76s1.defaultModel,
    detailLine: `${r76s1Node?.ip ?? cfg.r76s1.defaultIp}${r76s1Node?.metrics?.["CPU"] ? ` · CPU ${r76s1Node.metrics["CPU"]}` : typeof r76s1Node?.latencyMs === "number" ? ` · ${r76s1Node.latencyMs}ms` : ""}`,
    kind: "pve",
    state: r76s1Node?.state ?? "unknown",
    ip: r76s1Node?.ip ?? cfg.r76s1.defaultIp,
    model: cfg.r76s1.defaultModel,
    latencyMs: r76s1Node?.latencyMs,
    uplinkLabel: cfg.r76s1.uplinkLabel,
    roleBadge: cfg.r76s1.roleBadge,
    badgeText: statusBadgeText({ latencyMs: r76s1Node?.latencyMs, state: r76s1Node?.state }),
    summary: cfg.r76s1.defaultSummary,
    metrics: nodeMetricsFromRecord(r76s1Node?.metrics),
  };

  const br1State: HealthState = routerNode?.state ?? r76s1Node?.state ?? "unknown";
  const br1TopoNode: NodeWithoutBox = {
    id: cfg.router.id,
    assetId: cfg.router.assetId,
    label: cfg.router.defaultName,
    sublabel: cfg.router.defaultModel,
    detailLine: `${routerNode?.ip ?? cfg.router.defaultIp}${typeof routerNode?.latencyMs === "number" ? ` · ${routerNode.latencyMs}ms` : ""}`,
    kind: "router",
    state: br1State,
    ip: routerNode?.ip ?? cfg.router.defaultIp,
    model: cfg.router.defaultModel,
    latencyMs: routerNode?.latencyMs,
    uplinkLabel: cfg.router.uplinkLabel,
    roleBadge: cfg.router.roleBadge,
    badgeText: statusBadgeText({ latencyMs: routerNode?.latencyMs, state: br1State }),
    summary: cfg.router.defaultSummary,
    metrics:
      routerNode?.metrics
        ? nodeMetricsFromRecord(routerNode.metrics)
        : [{ label: "宿主机宿主态", value: r76s1Node?.ok ? `依赖 ${cfg.r76s1.defaultName} 正常` : "未知" }],
  };

  const gwTopoNode: NodeWithoutBox = {
    id: cfg.gateway.id,
    assetId: cfg.gateway.assetId,
    label: cfg.gateway.defaultName,
    sublabel: cfg.gateway.defaultModel,
    detailLine: `${gwNode?.ip ?? cfg.gateway.defaultIp}${homeSite?.version ? ` · v${homeSite.version}` : ""}`,
    kind: "gateway",
    state: gwState,
    focal: true,
    ip: gwNode?.ip ?? cfg.gateway.defaultIp,
    model: cfg.gateway.defaultModel,
    version: homeSite?.version,
    uplinkLabel: homeSite?.wanSummary ?? cfg.gateway.defaultUplinkLabel,
    roleBadge: cfg.gateway.roleBadge,
    badgeText: homeSite ? `${homeSite.deviceOnline}/${homeSite.deviceTotal}` : undefined,
    summary: cfg.gateway.defaultSummary,
    metrics: [
      ...(homeSite ? [{ label: "UniFi 站点名", value: homeSite.name }] : []),
      ...nodeMetricsFromRecord(gwNode?.metrics),
      ...(homeSite ? [{ label: "UniFi 在线", value: `${homeSite.deviceOnline}/${homeSite.deviceTotal}` }] : []),
    ],
  };

  const makePowerNode = (
    node: HomeInfraLocalNode | undefined,
    dev: HomeInfraSiteDevice | undefined,
    pCfg: typeof cfg.ups | typeof cfg.rps,
  ): NodeWithoutBox => {
    const state: HealthState = node?.state ?? (dev ? deviceStatusToHealth(dev.status) : "unknown");
    return {
      id: pCfg.id,
      assetId: pCfg.assetId,
      label: pCfg.defaultName,
      sublabel: pCfg.defaultModel,
      detailLine: node?.ip ?? dev?.ip ?? pCfg.defaultIp,
      kind: "power",
      state,
      ip: node?.ip ?? dev?.ip ?? pCfg.defaultIp,
      model: dev?.model ?? pCfg.defaultModel,
      version: dev?.version,
      uplinkLabel: pCfg.uplinkLabel,
      roleBadge: pCfg.roleBadge,
      badgeText: statusBadgeText({ latencyMs: node?.latencyMs, state, status: dev?.status }),
      summary: pCfg.defaultSummary,
      metrics: node ? nodeMetricsFromRecord(node.metrics) : dev ? buildDeviceNodeMetrics(dev) : [],
    };
  };

  const swPoeNode: NodeWithoutBox = {
    id: cfg.swPoe.id,
    assetId: cfg.swPoe.assetId,
    label: cfg.swPoe.defaultName,
    sublabel: cfg.swPoe.defaultModel,
    detailLine: swPoeDev?.ip ?? cfg.swPoe.defaultIp,
    kind: "switch",
    state: swPoeDev ? deviceStatusToHealth(swPoeDev.status) : "unknown",
    ip: swPoeDev?.ip ?? cfg.swPoe.defaultIp,
    model: swPoeDev?.model ?? cfg.swPoe.fullModel,
    version: swPoeDev?.version,
    uplinkLabel: cfg.swPoe.uplinkLabel,
    roleBadge: cfg.swPoe.roleBadge,
    badgeText: statusBadgeText({ status: swPoeDev?.status }),
    summary: cfg.swPoe.summary,
    metrics: swPoeDev ? buildDeviceNodeMetrics(swPoeDev) : [],
  };

  const swLiyixueNode: NodeWithoutBox = {
    id: cfg.swLiyixue.id,
    assetId: cfg.swLiyixue.assetId,
    label: cfg.swLiyixue.defaultName,
    sublabel: cfg.swLiyixue.defaultModel,
    detailLine: swLiyixueDev?.ip ?? cfg.swLiyixue.defaultIp,
    kind: "switch",
    state: swLiyixueDev ? deviceStatusToHealth(swLiyixueDev.status) : "unknown",
    ip: swLiyixueDev?.ip ?? cfg.swLiyixue.defaultIp,
    model: swLiyixueDev?.model ?? cfg.swLiyixue.fullModel,
    version: swLiyixueDev?.version,
    uplinkLabel: cfg.swLiyixue.uplinkLabel,
    roleBadge: cfg.swLiyixue.roleBadge,
    badgeText: statusBadgeText({ status: swLiyixueDev?.status }),
    summary: cfg.swLiyixue.summary,
    metrics: swLiyixueDev ? buildDeviceNodeMetrics(swLiyixueDev) : [],
  };

  const apCeilingNode: NodeWithoutBox = {
    id: cfg.apCeiling.id,
    assetId: cfg.apCeiling.assetId,
    label: cfg.apCeiling.defaultName,
    sublabel: apCeilingDev?.model ?? cfg.apCeiling.defaultModel,
    detailLine: apCeilingDev?.ip ?? cfg.apCeiling.defaultIp,
    kind: "ap",
    state: apCeilingDev ? deviceStatusToHealth(apCeilingDev.status) : "unknown",
    ip: apCeilingDev?.ip ?? cfg.apCeiling.defaultIp,
    model: apCeilingDev?.model ?? cfg.apCeiling.defaultModel,
    version: apCeilingDev?.version,
    uplinkLabel: cfg.apCeiling.uplinkLabel,
    roleBadge: cfg.apCeiling.roleBadge,
    badgeText: statusBadgeText({ status: apCeilingDev?.status }),
    summary: cfg.apCeiling.summary,
    metrics: apCeilingDev ? buildDeviceNodeMetrics(apCeilingDev) : [],
  };

  const unasTopoNode: NodeWithoutBox = {
    id: cfg.unas.id,
    assetId: cfg.unas.assetId,
    label: cfg.unas.defaultName,
    sublabel: cfg.unas.defaultModel,
    detailLine: `${unasNode?.ip ?? cfg.unas.defaultIp}${typeof unasNode?.latencyMs === "number" ? ` · ${unasNode.latencyMs}ms` : ""}`,
    kind: "nas",
    state: unasNode?.state ?? "unknown",
    ip: unasNode?.ip ?? cfg.unas.defaultIp,
    model: cfg.unas.defaultModel,
    latencyMs: unasNode?.latencyMs,
    uplinkLabel: cfg.unas.uplinkLabel,
    roleBadge: cfg.unas.roleBadge,
    badgeText: statusBadgeText({ latencyMs: unasNode?.latencyMs, state: unasNode?.state }),
    summary: unasNode?.summary ? `${cfg.unas.defaultSummary} (${unasNode.summary})` : cfg.unas.defaultSummary,
    metrics: nodeMetricsFromRecord(unasNode?.metrics),
  };

  const rs422TopoNode: NodeWithoutBox = {
    id: cfg.rs422.id,
    assetId: cfg.rs422.assetId,
    label: cfg.rs422.defaultName,
    sublabel: cfg.rs422.defaultModel,
    detailLine: `${rs422Node?.ip ?? cfg.rs422.defaultIp}${typeof rs422Node?.latencyMs === "number" ? ` · ${rs422Node.latencyMs}ms` : ""}`,
    kind: "nas",
    state: rs422Node?.state ?? "unknown",
    ip: rs422Node?.ip ?? cfg.rs422.defaultIp,
    model: cfg.rs422.defaultModel,
    latencyMs: rs422Node?.latencyMs,
    uplinkLabel: cfg.rs422.uplinkLabel,
    roleBadge: cfg.rs422.roleBadge,
    badgeText: statusBadgeText({ latencyMs: rs422Node?.latencyMs, state: rs422Node?.state }),
    summary: cfg.rs422.defaultSummary,
    metrics: nodeMetricsFromRecord(rs422Node?.metrics),
  };

  const r76s2TopoNode: NodeWithoutBox = {
    id: cfg.r76s2.id,
    assetId: cfg.r76s2.assetId,
    label: cfg.r76s2.defaultName,
    sublabel: cfg.r76s2.defaultModel,
    detailLine: `${r76s2Node?.ip ?? cfg.r76s2.defaultIp}${r76s2Node?.metrics?.["温度"] ? ` · ${r76s2Node.metrics["温度"]}` : ""}`,
    kind: "pve",
    state: r76s2Node?.state ?? "unknown",
    ip: r76s2Node?.ip ?? cfg.r76s2.defaultIp,
    model: cfg.r76s2.defaultModel,
    latencyMs: r76s2Node?.latencyMs,
    uplinkLabel: cfg.r76s2.uplinkLabel,
    roleBadge: cfg.r76s2.roleBadge,
    badgeText: statusBadgeText({ latencyMs: r76s2Node?.latencyMs, state: r76s2Node?.state }),
    summary: cfg.r76s2.defaultSummary,
    metrics: nodeMetricsFromRecord(r76s2Node?.metrics),
  };

  const poe2703Branches = buildApGroupOrExpandedNodes(
    wired2703Aps,
    cfg.apGroups.wired2703,
    expand2703,
    resolved,
  );
  const liyixue2603Branches = buildApGroupOrExpandedNodes(
    wired2603Aps,
    cfg.apGroups.wired2603,
    expand2603,
    resolved,
  );
  const upsBranchNode = makePowerNode(upsNode, upsDev, cfg.ups);
  const rpsBranchNode = makePowerNode(rpsNode, rpsDev, cfg.rps);

  const meshGuestNode: NodeWithoutBox | null = meshGuestDev
    ? {
        id: cfg.meshGuest.id,
        assetId: cfg.meshGuest.assetId,
        label: cfg.meshGuest.displayName,
        sublabel: meshGuestDev.model,
        detailLine: meshGuestDev.ip || undefined,
        kind: "ap",
        state: deviceStatusToHealth(meshGuestDev.status),
        ip: meshGuestDev.ip,
        model: meshGuestDev.model,
        version: meshGuestDev.version,
        uplinkLabel: cfg.meshGuest.uplinkLabel,
        roleBadge: cfg.meshGuest.roleBadge,
        badgeText: statusBadgeText({ status: meshGuestDev.status }),
        summary: cfg.meshGuest.summary,
        metrics: buildDeviceNodeMetrics(meshGuestDev),
      }
    : null;

  const meshLivingNode: NodeWithoutBox | null = meshLivingDev
    ? {
        id: cfg.meshLiving.id,
        assetId: cfg.meshLiving.assetId,
        label: cfg.meshLiving.displayName,
        sublabel: meshLivingDev.model,
        detailLine: meshLivingDev.ip || undefined,
        kind: "ap",
        state: deviceStatusToHealth(meshLivingDev.status),
        ip: meshLivingDev.ip,
        model: meshLivingDev.model,
        version: meshLivingDev.version,
        uplinkLabel: cfg.meshLiving.uplinkLabel,
        roleBadge: cfg.meshLiving.roleBadge,
        badgeText: statusBadgeText({ status: meshLivingDev.status }),
        summary: cfg.meshLiving.summary,
        metrics: buildDeviceNodeMetrics(meshLivingDev),
      }
    : null;

  const cameraTopoNode: NodeWithoutBox | null = cameraDev
    ? {
        id: cfg.camera.id,
        assetId: cfg.camera.assetId,
        label: cfg.camera.displayName,
        sublabel: cameraDev.model,
        detailLine: cameraDev.ip || undefined,
        kind: "camera",
        state: deviceStatusToHealth(cameraDev.status),
        ip: cameraDev.ip,
        model: cameraDev.model,
        version: cameraDev.version,
        uplinkLabel: cfg.camera.uplinkLabel,
        roleBadge: cfg.camera.roleBadge,
        badgeText: statusBadgeText({ status: cameraDev.status }),
        summary: cfg.camera.summary,
        metrics: buildDeviceNodeMetrics(cameraDev),
      }
    : null;

  const r76s2ChildrenNodes: Array<{ node: NodeWithoutBox; edgeLabel: string }> = [];
  for (const [svcNode, svcCfg] of [
    [haosNode, cfg.haos],
    [scryptedNode, cfg.scrypted],
  ] as const) {
    if (!svcNode) continue;
    r76s2ChildrenNodes.push({
      edgeLabel: svcCfg.edgeLabel,
      node: {
        id: svcCfg.id,
        assetId: svcCfg.assetId,
        label: svcCfg.defaultName,
        sublabel: svcCfg.defaultModel,
        detailLine: `${svcNode.ip}${typeof svcNode.latencyMs === "number" ? ` · ${svcNode.latencyMs}ms` : ""}`,
        kind: "service",
        state: svcNode.state,
        ip: svcNode.ip,
        model: svcCfg.defaultModel,
        latencyMs: svcNode.latencyMs,
        uplinkLabel: svcCfg.uplinkLabel,
        roleBadge: svcCfg.roleBadge,
        badgeText: statusBadgeText({ latencyMs: svcNode.latencyMs, state: svcNode.state }),
        summary: svcCfg.defaultSummary,
        metrics: nodeMetricsFromRecord(svcNode.metrics),
      },
    });
  }

  let extraOtherNode: NodeWithoutBox | null = null;
  if (remainingDevs.length > 0) {
    const remOnline = remainingDevs.filter((d) => d.status.toLowerCase() === "online").length;
    extraOtherNode = {
      id: "home-other-devs",
      assetId: "home-dev-other",
      label: "其他 UniFi 接入设备",
      sublabel: `${remOnline}/${remainingDevs.length} 在线`,
      kind: "ap-group",
      state: aggregateDeviceGroupState(remainingDevs),
      uplinkLabel: `${homeDisplayName} LAN`,
      roleBadge: "ACCESS · DISCOVERED",
      badgeText: `${remOnline}/${remainingDevs.length}`,
      summary: "UniFi 控制器新发现或暂未单独归类的接入设备清单。",
      children: remainingDevs,
    };
  }

  if (orientation === "vertical") {
    const ceilingChildren: VerticalChildBranch[] = [];
    if (meshGuestNode) {
      ceilingChildren.push({
        node: meshGuestNode,
        edgeLabel: cfg.meshGuest.edgeLabel,
        edgeStyle: "dashed",
        grandchildren: meshLivingNode
          ? [{ node: meshLivingNode, edgeLabel: cfg.meshLiving.edgeLabel, edgeStyle: "dashed" }]
          : [],
      });
    }
    if (cameraTopoNode) {
      ceilingChildren.push({
        node: cameraTopoNode,
        edgeLabel: cfg.camera.edgeLabel,
        edgeStyle: "dashed",
      });
    }

    const columns: VerticalColumnSpec[] = [
      {
        primary: swPoeNode,
        primaryEdgeLabel: cfg.swPoe.edgeLabel,
        primaryEdgeStyle: "solid",
        children: [
          ...poe2703Branches.map((b) => ({
            node: b.node,
            edgeLabel: b.edgeLabel,
            edgeStyle: "solid" as const,
          })),
          { node: upsBranchNode, edgeLabel: cfg.ups.edgeLabel, edgeStyle: "solid" },
          { node: rpsBranchNode, edgeLabel: cfg.rps.edgeLabel, edgeStyle: "solid" },
        ],
      },
      {
        primary: swLiyixueNode,
        primaryEdgeLabel: cfg.swLiyixue.edgeLabel,
        primaryEdgeStyle: "solid",
        children: liyixue2603Branches.map((b) => ({
          node: b.node,
          edgeLabel: b.edgeLabel,
          edgeStyle: "solid" as const,
        })),
      },
      {
        primary: apCeilingNode,
        primaryEdgeLabel: cfg.apCeiling.edgeLabel,
        primaryEdgeStyle: "solid",
        children: ceilingChildren,
      },
      {
        primary: unasTopoNode,
        primaryEdgeLabel: cfg.unas.edgeLabel,
        primaryEdgeStyle: "solid",
        children: extraOtherNode
          ? [{ node: extraOtherNode, edgeLabel: "LAN 发现", edgeStyle: "solid" }]
          : [],
      },
      {
        primary: rs422TopoNode,
        primaryEdgeLabel: cfg.rs422.edgeLabel,
        primaryEdgeStyle: "solid",
      },
      {
        primary: r76s2TopoNode,
        primaryEdgeLabel: cfg.r76s2.edgeLabel,
        primaryEdgeStyle: "solid",
        children: r76s2ChildrenNodes.map((b) => ({
          node: b.node,
          edgeLabel: b.edgeLabel,
          edgeStyle: "solid" as const,
        })),
      },
    ];

    const vSpec: VerticalBlueprintSpec = {
      viewId: "home",
      frameTitle: `SYSTEM TOPOLOGY · ${homeDisplayName}核心架构`,
      title: `${homeDisplayName}核心拓扑（纵向）`,
      subtitle: `${cfg.wan.label} · ${cfg.r76s1.defaultName} / ${cfg.router.defaultName} · ${cfg.gateway.defaultModel} · 万兆交换与存储算力`,
      caption: "纵向分层视图 · UniFi / PVE / NAS 实时状态",
      defaultSelectedId: cfg.gateway.id,
      wanNode: wanTopoNode,
      tier2Nodes: [
        { node: hv1TopoNode, edgeLabel: cfg.r76s1.edgeLabel, edgeStyle: "solid" },
        { node: br1TopoNode, edgeLabel: cfg.router.edgeLabel, edgeStyle: "solid" },
      ],
      tier2ToGatewayEdge: { label: cfg.gateway.edgeLabel, style: "solid", state: br1State },
      gatewayNode: gwTopoNode,
      bypassEdge: { label: cfg.wan.wan2EdgeLabel, style: "dashed", state: wanState },
      tierLabels: {
        t1: "广域网接入边界 (WAN / ONT)",
        t2: `边界虚拟化与分流路由 (${cfg.r76s1.defaultName} + ${cfg.router.defaultName})`,
        t3: `核心安全网关 (${cfg.gateway.defaultModel})`,
        t4: "核心汇聚交换 · 万兆存储 · 服务宿主机",
        t5: "无线 AP · 备电 · 虚拟化负载",
      },
      columns,
    };
    return layoutVerticalBlueprint(vSpec);
  }

  const poeChildren: TreeNodeSpec[] = [
    ...poe2703Branches.map((b) => ({
      id: b.node.id,
      col: 4,
      edgeLabel: b.edgeLabel,
      edgeStyle: "solid" as const,
      node: b.node,
    })),
    { id: cfg.ups.id, col: 4, edgeLabel: cfg.ups.edgeLabel, edgeStyle: "solid", node: upsBranchNode },
    { id: cfg.rps.id, col: 4, edgeLabel: cfg.rps.edgeLabel, edgeStyle: "solid", node: rpsBranchNode },
  ];

  const liyixueChildren: TreeNodeSpec[] = liyixue2603Branches.map((b) => ({
    id: b.node.id,
    col: 4,
    edgeLabel: b.edgeLabel,
    edgeStyle: "solid" as const,
    node: b.node,
  }));

  const ceilingChildren: TreeNodeSpec[] = [];
  if (meshGuestNode) {
    ceilingChildren.push({
      id: cfg.meshGuest.id,
      col: 4,
      edgeLabel: cfg.meshGuest.edgeLabel,
      edgeStyle: "dashed",
      node: meshGuestNode,
      children: meshLivingNode
        ? [
            {
              id: cfg.meshLiving.id,
              col: 5,
              edgeLabel: cfg.meshLiving.edgeLabel,
              edgeStyle: "dashed",
              node: meshLivingNode,
            },
          ]
        : [],
    });
  }
  if (cameraTopoNode) {
    ceilingChildren.push({
      id: cfg.camera.id,
      col: 4,
      edgeLabel: cfg.camera.edgeLabel,
      edgeStyle: "dashed",
      node: cameraTopoNode,
    });
  }

  const gatewayChildren: TreeNodeSpec[] = [
    {
      id: cfg.swPoe.id,
      col: 3,
      edgeLabel: cfg.swPoe.edgeLabel,
      edgeStyle: "solid",
      node: swPoeNode,
      children: poeChildren,
    },
    {
      id: cfg.swLiyixue.id,
      col: 3,
      edgeLabel: cfg.swLiyixue.edgeLabel,
      edgeStyle: "solid",
      node: swLiyixueNode,
      children: liyixueChildren,
    },
    {
      id: cfg.apCeiling.id,
      col: 3,
      edgeLabel: cfg.apCeiling.edgeLabel,
      edgeStyle: "solid",
      node: apCeilingNode,
      children: ceilingChildren,
    },
    {
      id: cfg.unas.id,
      col: 3,
      edgeLabel: cfg.unas.edgeLabel,
      edgeStyle: "solid",
      node: unasTopoNode,
    },
    {
      id: cfg.rs422.id,
      col: 3,
      edgeLabel: cfg.rs422.edgeLabel,
      edgeStyle: "solid",
      node: rs422TopoNode,
    },
    {
      id: cfg.r76s2.id,
      col: 3,
      edgeLabel: cfg.r76s2.edgeLabel,
      edgeStyle: "solid",
      node: r76s2TopoNode,
      children: r76s2ChildrenNodes.map((b) => ({
        id: b.node.id,
        col: 4,
        edgeLabel: b.edgeLabel,
        edgeStyle: "solid" as const,
        node: b.node,
      })),
    },
  ];
  if (extraOtherNode) {
    gatewayChildren.push({
      id: extraOtherNode.id,
      col: 3,
      edgeLabel: "LAN 接入",
      edgeStyle: "solid",
      node: extraOtherNode,
    });
  }

  const rootTree: TreeNodeSpec = {
    id: cfg.wan.id,
    col: 0,
    node: wanTopoNode,
    children: [
      {
        id: cfg.r76s1.id,
        col: 1,
        edgeLabel: cfg.r76s1.edgeLabel,
        edgeStyle: "solid",
        node: hv1TopoNode,
        children: [
          {
            id: cfg.gateway.id,
            col: 2,
            edgeLabel: cfg.gateway.edgeLabel,
            edgeStyle: "solid",
            node: gwTopoNode,
            children: gatewayChildren,
          },
        ],
      },
    ],
  };

  const wan2Edge: TopoEdge = {
    id: "home-wan->home-gateway-wan2",
    fromId: cfg.wan.id,
    toId: cfg.gateway.id,
    label: cfg.wan.wan2EdgeLabel,
    style: "dashed",
    state: wanState,
    secondary: true,
    archAbove: true,
  };

  return layoutTreeGraph(
    "home",
    `${homeDisplayName}核心拓扑（横向）`,
    `${cfg.wan.label} · ${cfg.r76s1.defaultName} / ${cfg.router.defaultName} · ${cfg.gateway.defaultModel} · 万兆交换与存储算力`,
    [rootTree],
    [wan2Edge],
    expand2703 || expand2603 ? 76 : 82,
    cfg.gateway.id,
    {
      frameTitle: `SYSTEM TOPOLOGY · ${homeDisplayName}核心架构`,
      caption: "横向分层视图 · UniFi / PVE / NAS 实时状态",
      columns: HOME_COLUMNS_HORIZ,
    },
  );
}

export function buildMultiSiteTopologyGraph(snap: HomeInfraStoredSnapshot): TopoGraph {
  const resolved = resolveEffectiveTopology(snap.topologyConfig);
  const orderedSites = [...snap.sites].sort((a, b) => {
    const af = a.managedFriend ? 1 : 0;
    const bf = b.managedFriend ? 1 : 0;
    if (af !== bf) return af - bf;
    if (a.name.toLowerCase().includes("home")) return -1;
    if (b.name.toLowerCase().includes("home")) return 1;
    return a.name.localeCompare(b.name);
  });

  const ownedSites = orderedSites.filter((s) => !s.managedFriend);
  const ownedOnlineSites = ownedSites.filter((s) => s.connected).length;
  const ownedOnlineDevs = ownedSites.reduce((acc, s) => acc + s.deviceOnline, 0);
  const ownedTotalDevs = ownedSites.reduce((acc, s) => acc + s.deviceTotal, 0);
  const hubState = combineWorstState(ownedSites.map((s) => (s.connected ? s.state : "outage")));

  const siteSpecs: TreeNodeSpec[] = orderedSites.map((site) => {
    const isHome = !site.managedFriend && site.name.toLowerCase().includes("home");
    const isLab = !site.managedFriend && (site.name.toLowerCase().includes("lab") || site.name.toLowerCase().includes("office"));
    const isHospital = !site.managedFriend && (site.name.toLowerCase().includes("hospital") || site.name.toLowerCase().includes("branch"));
    const friend = Boolean(site.managedFriend);
    const siteState: HealthState = friend ? "unknown" : site.connected ? site.state : "outage";
    const tabKey = isHome ? "home" : `site:${site.id}`;
    const siteAssetId = isHome
      ? resolved.home.gateway.assetId
      : isLab
        ? resolved.lab.gateway.assetId
        : isHospital
          ? resolved.hospital.gateway.assetId
          : resolved.partner.gateway.assetId;
    const siteDisplayName = resolved.resolveSiteDisplayName(site.name);
    const children: TreeNodeSpec[] = [];

    if (isHome) {
      const switches = site.devices.filter((d) => HOME_MULTI_SITE_CORE_SHORTNAMES.has(d.shortname.toUpperCase()));
      const wireless = site.devices.filter((d) => !isGatewayDevice(site, d) && !switches.includes(d));
      const nodesOk = snap.localNodes.filter((n) => n.ok).length;
      if (switches.length > 0) {
        const swOk = switches.filter((d) => d.status.toLowerCase() === "online").length;
        children.push({
          id: `ms:${site.id}:core`,
          col: 2,
          edgeLabel: "20G / 10G",
          edgeStyle: "solid",
          node: {
            id: `ms:${site.id}:core`,
            assetId: "home-dist-core",
            label: "核心交换与备电",
            sublabel: `${swOk}/${switches.length} 在线 · PoE/UPS/RPS`,
            kind: "switch",
            state: aggregateDeviceGroupState(switches),
            roleBadge: "核心分发",
            badgeText: `${swOk}/${switches.length}`,
            summary: `${resolved.home.swPoe.defaultName}、${resolved.home.swLiyixue.defaultName} 与机柜电源保护。`,
            children: switches,
            targetSiteTab: "home",
          },
        });
      }
      if (wireless.length > 0) {
        const wOk = wireless.filter((d) => d.status.toLowerCase() === "online").length;
        children.push({
          id: `ms:${site.id}:wireless`,
          col: 2,
          edgeLabel: `${wireless.length} 无线与安防`,
          edgeStyle: "solid",
          node: {
            id: `ms:${site.id}:wireless`,
            assetId: "home-wireless-mesh",
            label: "全站 Wi-Fi 与安防",
            sublabel: `${wOk}/${wireless.length} 在线`,
            kind: "ap-group",
            state: aggregateDeviceGroupState(wireless),
            roleBadge: "无线覆盖",
            badgeText: `${wOk}/${wireless.length}`,
            summary: `无线 AP 集群与安防节点（共 ${wireless.length} 台）。`,
            children: wireless,
            targetSiteTab: "home",
          },
        });
      }
      if (snap.localNodes.length > 0) {
        children.push({
          id: `ms:${site.id}:local`,
          col: 2,
          edgeLabel: "内网算力与存储",
          edgeStyle: "solid",
          node: {
            id: `ms:${site.id}:local`,
            assetId: "home-compute-storage",
            label: "本地算力与 NAS 集群",
            sublabel: `${nodesOk}/${snap.localNodes.length} 健康`,
            kind: "nas",
            state: combineWorstState(snap.localNodes.map((n) => n.state)),
            roleBadge: "本地节点",
            badgeText: `${nodesOk}/${snap.localNodes.length}`,
            summary: snap.localNodes.map((n) => n.name).slice(0, 6).join("、"),
            targetSiteTab: "home",
          },
        });
      }
    } else {
      const downstream = site.devices.filter((d) => !isGatewayDevice(site, d));
      const u6Pro = isLab ? downstream.find((d) => d.name.includes("Pro")) : undefined;
      const u6Mesh = isLab ? downstream.find((d) => d.name.includes("Mesh")) : undefined;
      if (isLab && u6Pro && u6Mesh) {
        children.push({
          id: `ms:${site.id}:u6pro`,
          col: 2,
          edgeLabel: resolved.lab.u6Pro.edgeLabelMulti,
          edgeStyle: "solid",
          node: {
            id: `ms:${site.id}:u6pro`,
            assetId: resolved.lab.u6Pro.assetId,
            label: resolved.lab.u6Pro.displayName,
            sublabel: `${u6Pro.model}${u6Pro.ip ? ` · ${u6Pro.ip}` : ""}`,
            kind: "ap",
            state: deviceStatusToHealth(u6Pro.status, friend),
            ip: u6Pro.ip,
            model: u6Pro.model,
            version: u6Pro.version,
            roleBadge: resolved.lab.u6Pro.roleBadgeMulti,
            badgeText: statusBadgeText({ status: u6Pro.status, managedFriend: friend }),
            summary: resolved.lab.u6Pro.summaryMulti,
            metrics: buildDeviceNodeMetrics(u6Pro),
            targetSiteTab: tabKey,
          },
          children: [
            {
              id: `ms:${site.id}:u6mesh`,
              col: 3,
              edgeLabel: resolved.lab.u6Mesh.edgeLabel,
              edgeStyle: "dashed",
              node: {
                id: `ms:${site.id}:u6mesh`,
                assetId: resolved.lab.u6Mesh.assetId,
                label: resolved.lab.u6Mesh.displayName,
                sublabel: `${u6Mesh.model}${u6Mesh.ip ? ` · ${u6Mesh.ip}` : ""}`,
                kind: "ap",
                state: deviceStatusToHealth(u6Mesh.status, friend),
                ip: u6Mesh.ip,
                model: u6Mesh.model,
                version: u6Mesh.version,
                roleBadge: resolved.lab.u6Mesh.roleBadgeMulti,
                badgeText: statusBadgeText({ status: u6Mesh.status, managedFriend: friend }),
                summary: resolved.lab.u6Mesh.summaryMulti,
                metrics: buildDeviceNodeMetrics(u6Mesh),
                targetSiteTab: tabKey,
              },
            },
          ],
        });
      } else if (downstream.length > 0) {
        for (const dev of downstream) {
          const meta = resolved.resolveSiteDeviceCanonicalMeta(site.name, dev, false);
          children.push({
            id: `ms:${site.id}:${dev.name}`,
            col: 2,
            edgeLabel: friend ? "有线 AP" : "LAN",
            edgeStyle: friend ? "dashed" : "solid",
            node: {
              id: `ms:${site.id}:${dev.name}`,
              assetId: meta.assetId,
              label: meta.displayName,
              sublabel: `${dev.model}${dev.ip ? ` · ${dev.ip}` : ""}`,
              kind: "ap",
              state: deviceStatusToHealth(dev.status, friend),
              ip: dev.ip,
              model: dev.model,
              version: dev.version,
              managedFriend: friend,
              roleBadge: meta.roleBadge,
              badgeText: statusBadgeText({ status: dev.status, managedFriend: friend }),
              summary: meta.summary ?? `${site.name} 站点下联设备 ${dev.model}`,
              metrics: buildDeviceNodeMetrics(dev),
              targetSiteTab: tabKey,
            },
          });
        }
      } else {
        children.push({
          id: `ms:${site.id}:integrated`,
          col: 2,
          edgeLabel: "一体路由",
          edgeStyle: "solid",
          node: {
            id: `ms:${site.id}:integrated`,
            assetId: isHospital ? resolved.hospital.wifi.assetId : `${siteAssetId}-wifi`,
            label: isHospital ? resolved.hospital.wifi.displayName : "内置 Wi-Fi 6 + LAN",
            sublabel: site.wanSummary || `${site.deviceOnline}/${site.deviceTotal} 在线`,
            kind: "ap",
            state: siteState,
            model: site.model,
            version: site.version,
            roleBadge: isHospital ? resolved.hospital.wifi.roleBadge : "一体化终端",
            badgeText: `${site.deviceOnline}/${site.deviceTotal}`,
            summary: `${siteDisplayName} 采用一体化网关与内置无线接入。`,
            children: site.devices,
            targetSiteTab: tabKey,
          },
        });
      }
    }

    return {
      id: `site:${site.id}`,
      col: 1,
      edgeLabel: friend ? "外部观测" : site.connected ? "Cloud 在线" : "站点离线",
      edgeStyle: friend ? "dashed" : "solid",
      edgeState: friend ? "unknown" : site.connected ? "operational" : "outage",
      node: {
        id: `site:${site.id}`,
        assetId: siteAssetId,
        label: siteDisplayName,
        sublabel: site.version ? `${site.model} · v${site.version}` : site.model,
        kind: "site",
        state: siteState,
        model: site.model,
        version: site.version,
        managedFriend: friend,
        uplinkLabel: site.wanSummary,
        roleBadge: friend ? "EXT · 外部观测" : "SITE · UNIFI",
        badgeText: friend ? "观测" : `${site.deviceOnline}/${site.deviceTotal}`,
        summary: site.wanSummary || `${site.model} 站点网关`,
        metrics: [
          { label: "UniFi 站点名", value: site.name },
          { label: "设备在线", value: `${site.deviceOnline}/${site.deviceTotal}` },
          ...(site.version ? [{ label: "UniFi OS", value: `v${site.version}` }] : []),
          ...(site.wanMetrics?.ispName ? [{ label: "ISP", value: site.wanMetrics.ispName }] : []),
          ...(typeof site.wanMetrics?.uptimePct === "number"
            ? [{ label: "WAN 在线率", value: `${site.wanMetrics.uptimePct.toFixed(2)}%` }]
            : []),
          ...(typeof site.wanMetrics?.avgLatencyMs === "number"
            ? [
                {
                  label: "WAN 延迟",
                  value: `${site.wanMetrics.avgLatencyMs}ms${typeof site.wanMetrics.maxLatencyMs === "number" ? ` (峰值 ${site.wanMetrics.maxLatencyMs}ms)` : ""}`,
                },
              ]
            : []),
          ...(typeof site.wanMetrics?.packetLossPct === "number"
            ? [{ label: "WAN 丢包", value: `${site.wanMetrics.packetLossPct.toFixed(2)}%` }]
            : []),
          ...(typeof site.wanMetrics?.speedtestDownMbps === "number" &&
          typeof site.wanMetrics?.speedtestUpMbps === "number"
            ? [
                {
                  label: "UniFi 测速",
                  value: `↓${site.wanMetrics.speedtestDownMbps.toFixed(0)} / ↑${site.wanMetrics.speedtestUpMbps.toFixed(0)} Mbps`,
                },
              ]
            : []),
          ...(site.wanSummary ? [{ label: "WAN 上联", value: site.wanSummary }] : []),
        ],
        children: site.devices,
        targetSiteTab: tabKey,
      },
      children,
    };
  });

  const captionNames = orderedSites.map((s) => resolved.resolveSiteDisplayName(s.name)).join(" · ") || "多站点全景";

  const hubRoot: TreeNodeSpec = {
    id: "cloud-hub",
    col: 0,
    node: {
      id: "cloud-hub",
      assetId: "opl-netfleet-ctrl",
      label: "UniFi · Tailnet 控制面",
      sublabel: `${ownedOnlineSites}/${ownedSites.length} 站点 · ${ownedOnlineDevs}/${ownedTotalDevs} 设备`,
      kind: "internet",
      state: hubState,
      focal: true,
      roleBadge: "CONTROL · MULTI-SITE",
      badgeText: `${ownedOnlineSites}/${ownedSites.length}`,
      summary: "UniFi Site Manager 站点状态与跨站路由",
      metrics: [
        { label: "在线站点", value: `${ownedOnlineSites}/${ownedSites.length}` },
        { label: "在线设备", value: `${ownedOnlineDevs}/${ownedTotalDevs}` },
      ],
    },
    children: siteSpecs,
  };

  return layoutTreeGraph(
    "multi-site",
    "多站点全景拓扑",
    "UniFi 多站点与跨站组网实时状态",
    [hubRoot],
    [],
    84,
    orderedSites[0] ? `site:${orderedSites[0].id}` : "cloud-hub",
    {
      frameTitle: "SYSTEM TOPOLOGY · 多站点全景",
      caption: captionNames,
      columns: MULTI_SITE_COLUMNS,
    },
  );
}

export function buildSingleSiteTopologyGraph(
  site: HomeInfraSiteSummary,
  options: BuildSingleSiteTopologyOptions = {},
): TopoGraph {
  const resolved = resolveEffectiveTopology(options.topologyConfig);
  const orientation: TopoOrientation = options.orientation ?? "vertical";
  const friend = Boolean(site.managedFriend);
  const siteState: HealthState = friend ? "unknown" : site.connected ? site.state : "outage";
  const downstream = site.devices.filter((d) => !isGatewayDevice(site, d));
  const lowerName = site.name.toLowerCase();
  const isLab = !friend && (lowerName.includes("lab") || lowerName.includes("office"));
  const isHospital = !friend && (lowerName.includes("hospital") || lowerName.includes("branch"));

  const wanInspectMetrics: TopoMetric[] = [];
  if (site.wanMetrics?.ispName) wanInspectMetrics.push({ label: "运营商", value: site.wanMetrics.ispName });
  if (site.wanMetrics?.externalIp) wanInspectMetrics.push({ label: "出口 IP", value: site.wanMetrics.externalIp });
  if (typeof site.wanMetrics?.uptimePct === "number") {
    wanInspectMetrics.push({ label: "24h 在线率", value: `${site.wanMetrics.uptimePct.toFixed(2)}%` });
  }
  if (typeof site.wanMetrics?.avgLatencyMs === "number") {
    wanInspectMetrics.push({
      label: "平均 / 峰值延迟",
      value: `${site.wanMetrics.avgLatencyMs} / ${site.wanMetrics.maxLatencyMs ?? "--"} ms`,
    });
  }
  if (typeof site.wanMetrics?.packetLossPct === "number") {
    wanInspectMetrics.push({ label: "24h 丢包率", value: `${site.wanMetrics.packetLossPct.toFixed(2)}%` });
  }
  if (typeof site.wanMetrics?.speedtestDownMbps === "number" && typeof site.wanMetrics?.speedtestUpMbps === "number") {
    wanInspectMetrics.push({
      label: "UniFi Speedtest",
      value: `↓${site.wanMetrics.speedtestDownMbps.toFixed(0)} / ↑${site.wanMetrics.speedtestUpMbps.toFixed(0)} Mbps`,
    });
  }

  const wanSub =
    site.wanMetrics?.ispName && typeof site.wanMetrics?.avgLatencyMs === "number"
      ? `${site.wanMetrics.ispName} · ${site.wanMetrics.avgLatencyMs}ms`
      : site.wanSummary || "广域网双线 / 主线";
  const wanBadge =
    typeof site.wanMetrics?.avgLatencyMs === "number"
      ? `${site.wanMetrics.avgLatencyMs}ms`
      : statusBadgeText({ state: siteState, managedFriend: friend });

  const gwAssetId = isLab
    ? resolved.lab.gateway.assetId
    : isHospital
      ? resolved.hospital.gateway.assetId
      : resolved.partner.gateway.assetId;
  const gwDisplayName = isLab
    ? resolved.lab.gateway.displayName
    : isHospital
      ? resolved.hospital.gateway.displayName
      : friend
        ? resolved.partner.gateway.displayName
        : site.name;

  const gatewayNode: NodeWithoutBox = {
    id: `site:${site.id}`,
    assetId: gwAssetId,
    label: gwDisplayName,
    sublabel: `${site.model}${site.version ? ` · v${site.version}` : ""}`,
    kind: "gateway",
    state: siteState,
    focal: true,
    model: site.model,
    version: site.version,
    managedFriend: friend,
    uplinkLabel: site.wanSummary,
    roleBadge: friend ? resolved.partner.gateway.roleBadge : "CORE · GATEWAY",
    badgeText: friend ? "观测" : `${site.deviceOnline}/${site.deviceTotal}`,
    summary: isLab
      ? resolved.lab.gateway.summary
      : isHospital
        ? resolved.hospital.gateway.summary
        : friend
          ? resolved.partner.gateway.summary
          : `${site.name} (${site.model})，当前在线设备 ${site.deviceOnline}/${site.deviceTotal}。`,
    metrics: [
      { label: "UniFi 站点名", value: site.name },
      { label: "在线设备", value: `${site.deviceOnline}/${site.deviceTotal}` },
      ...(site.version ? [{ label: "UniFi OS", value: `v${site.version}` }] : []),
      ...(site.wanSummary ? [{ label: "WAN 状态", value: site.wanSummary }] : []),
    ],
    children: site.devices,
  };

  if (orientation === "vertical") {
    let wanNode: NodeWithoutBox;
    let tier2Nodes: VerticalBlueprintSpec["tier2Nodes"] = [];
    let tier2ToGatewayEdge: VerticalBlueprintSpec["tier2ToGatewayEdge"] = {
      label: "WAN",
      style: friend ? "dashed" : "solid",
      state: siteState,
    };
    let bypassEdge: VerticalBlueprintSpec["bypassEdge"];
    const columns: VerticalColumnSpec[] = [];

    if (isLab) {
      const cfg = resolved.lab;
      wanNode = {
        id: `${site.id}:wan`,
        assetId: cfg.cpe.assetId,
        label: cfg.cpe.displayName,
        sublabel: cfg.cpe.ip,
        detailLine:
          site.wanMetrics?.ispName && typeof site.wanMetrics?.avgLatencyMs === "number"
            ? `${site.wanMetrics.ispName} · ${site.wanMetrics.avgLatencyMs}ms`
            : cfg.cpe.model,
        kind: "internet",
        state: siteState,
        ip: cfg.cpe.ip,
        model: cfg.cpe.model,
        uplinkLabel: cfg.cpe.uplinkLabel,
        roleBadge: cfg.cpe.roleBadge,
        badgeText: wanBadge,
        summary: cfg.cpe.summary,
        metrics: wanInspectMetrics,
      };
      tier2Nodes = [
        {
          edgeLabel: cfg.router.edgeLabel,
          edgeStyle: "solid",
          edgeState: siteState,
          node: {
            id: `${site.id}:router`,
            assetId: cfg.router.assetId,
            label: cfg.router.displayName,
            sublabel: cfg.router.ip,
            detailLine: cfg.router.model,
            kind: "router",
            state: siteState,
            ip: cfg.router.ip,
            model: cfg.router.model,
            uplinkLabel: cfg.router.uplinkLabel,
            roleBadge: cfg.router.roleBadge,
            badgeText: statusBadgeText({ state: siteState }),
            summary: cfg.router.summary,
          },
        },
      ];
      tier2ToGatewayEdge = { label: cfg.router.toGatewayEdgeLabel, style: "solid", state: siteState };
      bypassEdge = { label: cfg.cpe.wan2EdgeLabel, style: "dashed", state: siteState };

      const u6Pro = downstream.find((d) => d.name.includes("Pro"));
      const u6Mesh = downstream.find((d) => d.name.includes("Mesh"));
      if (u6Pro) {
        columns.push({
          primaryEdgeLabel: cfg.u6Pro.edgeLabelSingle,
          primaryEdgeStyle: "solid",
          primary: {
            id: `${site.id}:${u6Pro.name}`,
            assetId: cfg.u6Pro.assetId,
            label: cfg.u6Pro.displayName,
            sublabel: u6Pro.model,
            detailLine: u6Pro.ip || undefined,
            kind: "ap",
            state: deviceStatusToHealth(u6Pro.status, friend),
            ip: u6Pro.ip,
            model: u6Pro.model,
            version: u6Pro.version,
            uplinkLabel: cfg.u6Pro.uplinkLabel,
            roleBadge: cfg.u6Pro.roleBadgeSingle,
            badgeText: statusBadgeText({ status: u6Pro.status, managedFriend: friend }),
            summary: cfg.u6Pro.summarySingle,
            metrics: buildDeviceNodeMetrics(u6Pro),
          },
          children: u6Mesh
            ? [
                {
                  edgeLabel: cfg.u6Mesh.edgeLabel,
                  edgeStyle: "dashed",
                  node: {
                    id: `${site.id}:${u6Mesh.name}`,
                    assetId: cfg.u6Mesh.assetId,
                    label: cfg.u6Mesh.displayName,
                    sublabel: u6Mesh.model,
                    detailLine: u6Mesh.ip || undefined,
                    kind: "ap",
                    state: deviceStatusToHealth(u6Mesh.status, friend),
                    ip: u6Mesh.ip,
                    model: u6Mesh.model,
                    version: u6Mesh.version,
                    uplinkLabel: cfg.u6Mesh.uplinkLabel,
                    roleBadge: cfg.u6Mesh.roleBadgeSingle,
                    badgeText: statusBadgeText({ status: u6Mesh.status, managedFriend: friend }),
                    summary: cfg.u6Mesh.summarySingle,
                    metrics: buildDeviceNodeMetrics(u6Mesh),
                  },
                },
              ]
            : [],
        });
      }
      columns.push({
        primaryEdgeLabel: cfg.nas.edgeLabel,
        primaryEdgeStyle: "dashed",
        primaryEdgeState: "unknown",
        primary: {
          id: `${site.id}:nas`,
          assetId: cfg.nas.assetId,
          label: cfg.nas.displayName,
          sublabel: cfg.nas.model,
          detailLine: cfg.nas.ip,
          kind: "nas",
          state: "unknown",
          ip: cfg.nas.ip,
          model: cfg.nas.model,
          uplinkLabel: cfg.nas.uplinkLabel,
          roleBadge: cfg.nas.roleBadge,
          badgeText: cfg.nas.edgeLabel.includes("断") ? "链路断开" : "存储",
          summary: cfg.nas.summary,
        },
      });
    } else if (isHospital) {
      const cfg = resolved.hospital;
      wanNode = {
        id: `${site.id}:wan`,
        assetId: cfg.router.assetId,
        label: cfg.router.displayName,
        sublabel: wanMetricsLabel(wanSub, cfg.router.ip),
        kind: "router",
        state: siteState,
        ip: cfg.router.ip,
        model: cfg.router.model,
        uplinkLabel: cfg.router.summary,
        roleBadge: cfg.router.roleBadge,
        badgeText: wanBadge,
        summary: cfg.router.summary,
        metrics: wanInspectMetrics,
      };
      tier2ToGatewayEdge = { label: cfg.router.edgeLabel, style: "solid", state: siteState };

      columns.push(
        {
          primaryEdgeLabel: cfg.wifi.edgeLabel,
          primaryEdgeStyle: "solid",
          primary: {
            id: `${site.id}:builtin-ap`,
            assetId: cfg.wifi.assetId,
            label: cfg.wifi.displayName,
            sublabel: cfg.wifi.model,
            kind: "ap",
            state: siteState,
            model: site.model,
            version: site.version,
            roleBadge: cfg.wifi.roleBadge,
            badgeText: `${site.deviceOnline}/${site.deviceTotal}`,
            summary: cfg.wifi.summary,
            children: site.devices,
          },
        },
        {
          primaryEdgeLabel: cfg.glkvm.edgeLabel,
          primaryEdgeStyle: "solid",
          primaryEdgeState: siteState,
          primary: {
            id: `${site.id}:glkvm`,
            assetId: cfg.glkvm.assetId,
            label: cfg.glkvm.displayName,
            sublabel: cfg.glkvm.model,
            kind: "service",
            state: siteState,
            model: cfg.glkvm.model,
            uplinkLabel: cfg.glkvm.uplinkLabel,
            roleBadge: cfg.glkvm.roleBadge,
            badgeText: statusBadgeText({ state: siteState }),
            summary: cfg.glkvm.summary,
          },
        },
      );
    } else {
      wanNode = {
        id: `${site.id}:wan`,
        assetId: friend ? "partner-wan-01" : `${site.id}-wan`,
        label: `${site.name} WAN 上联`,
        sublabel: wanSub,
        kind: "internet",
        state: siteState,
        managedFriend: friend,
        roleBadge: friend ? "EXT · 双 WAN 上联" : "ACCESS · WAN",
        badgeText: wanBadge,
        summary: site.wanSummary || "站点上游广域网接入",
        ...(wanInspectMetrics.length > 0 ? { metrics: wanInspectMetrics } : {}),
      };
      if (downstream.length > 0) {
        for (const dev of downstream) {
          const meta = resolved.resolveSiteDeviceCanonicalMeta(site.name, dev, false);
          columns.push({
            primaryEdgeLabel: friend ? "有线 AP" : "LAN",
            primaryEdgeStyle: friend ? "dashed" : "solid",
            primary: {
              id: `${site.id}:${dev.name}`,
              assetId: meta.assetId,
              label: meta.displayName,
              sublabel: `${dev.model}${dev.ip ? ` · ${dev.ip}` : ""}`,
              kind: "ap",
              state: deviceStatusToHealth(dev.status, friend),
              ip: dev.ip,
              model: dev.model,
              version: dev.version,
              managedFriend: friend,
              roleBadge: meta.roleBadge,
              badgeText: statusBadgeText({ status: dev.status, managedFriend: friend }),
              summary: meta.summary ?? `${site.name} 站点下联接入点 ${dev.model}`,
              metrics: buildDeviceNodeMetrics(dev),
            },
          });
        }
      } else {
        columns.push({
          primaryEdgeLabel: "内置 Wi-Fi",
          primaryEdgeStyle: "solid",
          primary: {
            id: `${site.id}:builtin-ap`,
            assetId: `${gwAssetId}-wifi`,
            label: `${site.name} Wi-Fi / LAN`,
            sublabel: "一体化集成接入点",
            kind: "ap",
            state: siteState,
            model: site.model,
            version: site.version,
            roleBadge: "ACCESS · INTEGRATED",
            badgeText: `${site.deviceOnline}/${site.deviceTotal}`,
            summary: `${site.name} 采用 ${site.model} 一体机承载无线与有线客户端接入。`,
            children: site.devices,
          },
        });
      }
    }

    const siteTitle = resolved.resolveSiteDisplayName(site.name);
    return layoutVerticalBlueprint({
      viewId: `site:${site.id}`,
      frameTitle: `SYSTEM TOPOLOGY · ${siteTitle} (${site.name.toUpperCase()})`,
      title: `${siteTitle} 拓扑（纵向）`,
      subtitle: `${site.model}${site.version ? ` · v${site.version}` : ""} · 在线 ${site.deviceOnline}/${site.deviceTotal}`,
      caption: `${siteTitle} · ${site.wanSummary || site.model}`,
      defaultSelectedId: `site:${site.id}`,
      wanNode,
      tier2Nodes,
      tier2ToGatewayEdge,
      gatewayNode,
      bypassEdge,
      tierLabels: {
        t1: isHospital ? `边界分流路由 (${resolved.hospital.router.model})` : "广域网接入边界 (WAN / CPE)",
        t2: isLab ? `边界分流路由 (${resolved.lab.router.model})` : undefined,
        t3: "站点核心安全网关",
        t4: "下游接入 · 无线覆盖 · 存储终端",
        t5: isLab ? "无线 Mesh 扩展" : undefined,
      },
      columns,
    });
  }

  const childSpecs: TreeNodeSpec[] = [];
  if (isLab) {
    const cfg = resolved.lab;
    const u6Pro = downstream.find((d) => d.name.includes("Pro"));
    const u6Mesh = downstream.find((d) => d.name.includes("Mesh"));
    if (u6Pro) {
      childSpecs.push({
        id: `${site.id}:${u6Pro.name}`,
        col: 2,
        edgeLabel: cfg.u6Pro.edgeLabelSingle,
        edgeStyle: "solid",
        node: {
          id: `${site.id}:${u6Pro.name}`,
          assetId: cfg.u6Pro.assetId,
          label: cfg.u6Pro.displayName,
          sublabel: `${u6Pro.model}${u6Pro.ip ? ` · ${u6Pro.ip}` : ""}`,
          kind: "ap",
          state: deviceStatusToHealth(u6Pro.status, friend),
          ip: u6Pro.ip,
          model: u6Pro.model,
          version: u6Pro.version,
          uplinkLabel: cfg.u6Pro.uplinkLabel,
          roleBadge: cfg.u6Pro.roleBadgeSingle,
          badgeText: statusBadgeText({ status: u6Pro.status, managedFriend: friend }),
          summary: cfg.u6Pro.summarySingle,
          metrics: buildDeviceNodeMetrics(u6Pro),
        },
        children: u6Mesh
          ? [
              {
                id: `${site.id}:${u6Mesh.name}`,
                col: 3,
                edgeLabel: cfg.u6Mesh.edgeLabel,
                edgeStyle: "dashed",
                node: {
                  id: `${site.id}:${u6Mesh.name}`,
                  assetId: cfg.u6Mesh.assetId,
                  label: cfg.u6Mesh.displayName,
                  sublabel: `${u6Mesh.model}${u6Mesh.ip ? ` · ${u6Mesh.ip}` : ""}`,
                  kind: "ap",
                  state: deviceStatusToHealth(u6Mesh.status, friend),
                  ip: u6Mesh.ip,
                  model: u6Mesh.model,
                  version: u6Mesh.version,
                  uplinkLabel: cfg.u6Mesh.uplinkLabel,
                  roleBadge: cfg.u6Mesh.roleBadgeSingle,
                  badgeText: statusBadgeText({ status: u6Mesh.status, managedFriend: friend }),
                  summary: cfg.u6Mesh.summarySingle,
                  metrics: buildDeviceNodeMetrics(u6Mesh),
                },
              },
            ]
          : [],
      });
    }
    childSpecs.push({
      id: `${site.id}:nas`,
      col: 2,
      edgeLabel: cfg.nas.edgeLabel,
      edgeStyle: "dashed",
      edgeState: "unknown",
      node: {
        id: `${site.id}:nas`,
        assetId: cfg.nas.assetId,
        label: cfg.nas.displayName,
        sublabel: `${cfg.nas.model} · ${cfg.nas.ip}`,
        kind: "nas",
        state: "unknown",
        ip: cfg.nas.ip,
        model: cfg.nas.model,
        uplinkLabel: cfg.nas.uplinkLabel,
        roleBadge: cfg.nas.roleBadge,
        badgeText: cfg.nas.edgeLabel.includes("断") ? "链路断开" : "存储",
        summary: cfg.nas.summary,
      },
    });
  } else if (isHospital) {
    const cfg = resolved.hospital;
    childSpecs.push(
      {
        id: `${site.id}:builtin-ap`,
        col: 2,
        edgeLabel: cfg.wifi.edgeLabel,
        edgeStyle: "solid",
        node: {
          id: `${site.id}:builtin-ap`,
          assetId: cfg.wifi.assetId,
          label: cfg.wifi.displayName,
          sublabel: cfg.wifi.model,
          kind: "ap",
          state: siteState,
          model: site.model,
          version: site.version,
          roleBadge: cfg.wifi.roleBadge,
          badgeText: `${site.deviceOnline}/${site.deviceTotal}`,
          summary: cfg.wifi.summary,
          children: site.devices,
        },
      },
      {
        id: `${site.id}:glkvm`,
        col: 2,
        edgeLabel: cfg.glkvm.edgeLabel,
        edgeStyle: "solid",
        node: {
          id: `${site.id}:glkvm`,
          assetId: cfg.glkvm.assetId,
          label: cfg.glkvm.displayName,
          sublabel: cfg.glkvm.model,
          kind: "service",
          state: siteState,
          model: cfg.glkvm.model,
          uplinkLabel: cfg.glkvm.uplinkLabel,
          roleBadge: cfg.glkvm.roleBadge,
          badgeText: statusBadgeText({ state: siteState }),
          summary: cfg.glkvm.summary,
        },
      },
    );
  } else if (downstream.length > 0) {
    for (const dev of downstream) {
      const meta = resolved.resolveSiteDeviceCanonicalMeta(site.name, dev, false);
      childSpecs.push({
        id: `${site.id}:${dev.name}`,
        col: 2,
        edgeLabel: friend ? "有线 AP" : "LAN",
        edgeStyle: friend ? "dashed" : "solid",
        node: {
          id: `${site.id}:${dev.name}`,
          assetId: meta.assetId,
          label: meta.displayName,
          sublabel: `${dev.model}${dev.ip ? ` · ${dev.ip}` : ""}`,
          kind: "ap",
          state: deviceStatusToHealth(dev.status, friend),
          ip: dev.ip,
          model: dev.model,
          version: dev.version,
          managedFriend: friend,
          roleBadge: meta.roleBadge,
          badgeText: statusBadgeText({ status: dev.status, managedFriend: friend }),
          summary: meta.summary ?? `${site.name} 站点下联接入点 ${dev.model}`,
          metrics: buildDeviceNodeMetrics(dev),
        },
      });
    }
  }

  const rootSpec: TreeNodeSpec = {
    id: `${site.id}:wan`,
    col: 0,
    node: {
      id: `${site.id}:wan`,
      assetId: isLab ? resolved.lab.cpe.assetId : isHospital ? resolved.hospital.router.assetId : `${site.id}-wan`,
      label: isLab ? resolved.lab.cpe.displayName : isHospital ? resolved.hospital.router.displayName : `${site.name} WAN 上联`,
      sublabel: wanSub,
      kind: isHospital ? "router" : "internet",
      state: siteState,
      managedFriend: friend,
      roleBadge: friend ? "外部宽带" : "上游链路",
      badgeText: wanBadge,
      summary: site.wanSummary || "站点上游广域网接入",
      ...(wanInspectMetrics.length > 0 ? { metrics: wanInspectMetrics } : {}),
    },
    children: [
      {
        id: `site:${site.id}`,
        col: 1,
        edgeLabel: "WAN",
        edgeStyle: friend ? "dashed" : "solid",
        node: gatewayNode,
        children: childSpecs,
      },
    ],
  };

  const siteTitle = resolved.resolveSiteDisplayName(site.name);
  return layoutTreeGraph(
    `site:${site.id}`,
    `${siteTitle} 拓扑（横向）`,
    `${site.model}${site.version ? ` · v${site.version}` : ""} · 在线 ${site.deviceOnline}/${site.deviceTotal}`,
    [rootSpec],
    [],
    84,
    `site:${site.id}`,
    {
      frameTitle: `SYSTEM TOPOLOGY · ${siteTitle} (${site.name.toUpperCase()})`,
      caption: `${siteTitle} · ${site.wanSummary || site.model}`,
      columns: SINGLE_SITE_COLUMNS,
    },
  );
}

function wanMetricsLabel(wanSub: string, fallbackIp: string): string {
  return wanSub && wanSub !== "广域网双线 / 主线" ? wanSub : fallbackIp;
}
