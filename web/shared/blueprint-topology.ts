import type { HealthState, HomeInfraSiteDevice } from "../../src/types.ts";
import { badgeClassForState, esc, infraStateLabel } from "./format.ts";
import { localizeDynamicText, tr } from "./i18n.ts";

export type TopoNodeKind =
  | "internet"
  | "router"
  | "gateway"
  | "switch"
  | "ap"
  | "ap-group"
  | "nas"
  | "pve"
  | "service"
  | "power"
  | "camera"
  | "site"
  | "edge"
  | "cluster"
  | "cloud"
  | "backup"
  | "runner";

export type TopoOrientation = "horizontal" | "vertical";

export interface TopoColumn {
  col: number;
  code: string;
  label: string;
  focal?: boolean;
}

export interface TopoTier {
  code: string;
  label: string;
  x: number;
  y: number;
  ruleX: number;
  ruleY: number;
  focal?: boolean;
}

export interface TopoMetric {
  label: string;
  value: string;
}

export interface TopoInspectorChild {
  name: string;
  sub?: string;
  state: HealthState;
  badgeText?: string;
}

export interface TopoNode {
  id: string;
  assetId?: string;
  label: string;
  sublabel: string;
  detailLine?: string;
  kind: TopoNodeKind;
  state: HealthState;
  focal?: boolean;
  ip?: string;
  model?: string;
  version?: string;
  latencyMs?: number;
  uplinkLabel?: string;
  roleBadge?: string;
  badgeText?: string;
  managedFriend?: boolean;
  summary?: string;
  metrics?: TopoMetric[];
  children?: HomeInfraSiteDevice[];
  inspectorChildren?: TopoInspectorChild[];
  targetSiteTab?: string;
  jumpRegionId?: string;
  expandGroupId?: string;
  isExpanded?: boolean;
  x: number;
  y: number;
  w: number;
  h: number;
  parentId?: string;
}

export type TopoEdgeRouteKind =
  | "horizontal"
  | "archAbove"
  | "verticalStep"
  | "verticalBypassRight"
  | "verticalBus"
  | "verticalSpineChild"
  | "verticalDirect";

export interface TopoEdge {
  id: string;
  fromId: string;
  toId: string;
  label?: string;
  style: "solid" | "dashed";
  state: HealthState;
  secondary?: boolean;
  archAbove?: boolean;
  routeKind?: TopoEdgeRouteKind;
  spineX?: number;
  busY?: number;
  bypassX?: number;
  pillX?: number;
  pillY?: number;
}

export interface TopoGraph {
  viewId: string;
  orientation?: TopoOrientation;
  frameTitle?: string;
  title: string;
  subtitle: string;
  caption?: string;
  width: number;
  height: number;
  columns?: TopoColumn[];
  tiers?: TopoTier[];
  nodes: TopoNode[];
  edges: TopoEdge[];
  defaultSelectedId: string;
}

export type TopoZoom = "fit" | number;

export interface TreeNodeSpec {
  id: string;
  col: number;
  node: Omit<TopoNode, "x" | "y" | "w" | "h">;
  edgeLabel?: string;
  edgeStyle?: "solid" | "dashed";
  edgeState?: HealthState;
  children?: TreeNodeSpec[];
}

export interface LayoutTreeMeta {
  frameTitle?: string;
  caption?: string;
  columns?: TopoColumn[];
}

export interface VerticalChildBranch {
  node: Omit<TopoNode, "x" | "y" | "w" | "h">;
  edgeLabel?: string;
  edgeStyle?: "solid" | "dashed";
  edgeState?: HealthState;
  grandchildren?: Array<{
    node: Omit<TopoNode, "x" | "y" | "w" | "h">;
    edgeLabel?: string;
    edgeStyle?: "solid" | "dashed";
    edgeState?: HealthState;
  }>;
}

export interface VerticalColumnSpec {
  primary: Omit<TopoNode, "x" | "y" | "w" | "h">;
  primaryEdgeLabel?: string;
  primaryEdgeStyle?: "solid" | "dashed";
  primaryEdgeState?: HealthState;
  children?: VerticalChildBranch[];
}

export interface VerticalBlueprintSpec {
  viewId: string;
  frameTitle?: string;
  title: string;
  subtitle: string;
  caption?: string;
  defaultSelectedId: string;
  wanNode: Omit<TopoNode, "x" | "y" | "w" | "h">;
  tier2Nodes?: Array<{
    node: Omit<TopoNode, "x" | "y" | "w" | "h">;
    edgeLabel?: string;
    edgeStyle?: "solid" | "dashed";
    edgeState?: HealthState;
  }>;
  tier2ToGatewayEdge?: { label?: string; style?: "solid" | "dashed"; state?: HealthState };
  gatewayNode: Omit<TopoNode, "x" | "y" | "w" | "h">;
  bypassEdge?: {
    label?: string;
    style?: "solid" | "dashed";
    state?: HealthState;
  };
  tierLabels: {
    t1: string;
    t2?: string;
    t3: string;
    t4: string;
    t5?: string;
  };
  columns: VerticalColumnSpec[];
}

const NODE_W = 276;
const NODE_H = 78;
const COL_STEP = 396;
const MARGIN_X = 20;
const TOP_MARGIN = 58;
const BOTTOM_MARGIN = 24;

export function deviceStatusToHealth(status: string | undefined, managedFriend?: boolean): HealthState {
  if (managedFriend) return "unknown";
  const normalized = (status ?? "").trim().toLowerCase();
  if (normalized === "online") return "operational";
  if (normalized === "offline" || normalized === "disconnected") return "outage";
  return "unknown";
}

export function unifiStatusZh(status: string): string {
  const s = status.trim().toLowerCase();
  if (s === "online") return tr("在线", "Online");
  if (s === "offline" || s === "disconnected") return tr("离线", "Offline");
  return status;
}

export function combineWorstState(states: HealthState[]): HealthState {
  if (states.length === 0) return "unknown";
  if (states.includes("outage")) return "outage";
  if (states.includes("degraded")) return "degraded";
  if (states.includes("operational")) return "operational";
  return "unknown";
}

export function aggregateDeviceGroupState(devices: HomeInfraSiteDevice[]): HealthState {
  if (devices.length === 0) return "unknown";
  const onlineCount = devices.filter((d) => d.status.toLowerCase() === "online").length;
  if (onlineCount === devices.length) return "operational";
  if (onlineCount === 0) return "outage";
  return "degraded";
}

function estimateSvgCharWidth(code: number, fontSizePx: number, mono = false): number {
  if (code > 0x2e80) return fontSizePx * 1.08;
  if (mono) return fontSizePx * 0.65;
  return code >= 65 && code <= 90 ? fontSizePx * 0.72 : fontSizePx * 0.62;
}

export function estimateSvgTextWidth(text: string, fontSizePx: number, mono = false): number {
  let used = 0;
  for (let i = 0; i < text.length; i += 1) {
    used += estimateSvgCharWidth(text.charCodeAt(i), fontSizePx, mono);
  }
  return used;
}

export function truncateSvgText(text: string, maxPx: number, fontSizePx: number, mono = false): string {
  if (!text || maxPx <= 0) return "";
  if (estimateSvgTextWidth(text, fontSizePx, mono) <= maxPx) {
    return text;
  }
  const ellipsisW = fontSizePx * 0.95;
  const budget = Math.max(fontSizePx * 0.65, maxPx - ellipsisW);
  let used = 0;
  let cutIdx = 0;
  for (let i = 0; i < text.length; i += 1) {
    const charW = estimateSvgCharWidth(text.charCodeAt(i), fontSizePx, mono);
    if (used + charW > budget) {
      break;
    }
    used += charW;
    cutIdx = i + 1;
  }
  return `${text.slice(0, Math.max(1, cutIdx))}…`;
}

export function nodeMetricsFromRecord(record?: Record<string, string | number | boolean | null>): TopoMetric[] {
  if (!record) return [];
  return Object.entries(record)
    .filter(([, v]) => v !== null && v !== undefined && v !== "")
    .map(([label, v]) => ({
      label: localizeDynamicText(label),
      value:
        typeof v === "string" && (v === "online" || v === "offline")
          ? unifiStatusZh(v)
          : localizeDynamicText(String(v)),
    }));
}

export function layoutTreeGraph(
  viewId: string,
  title: string,
  subtitle: string,
  roots: TreeNodeSpec[],
  extraEdges: TopoEdge[],
  rowPitch: number,
  preferredDefaultId: string,
  meta: LayoutTreeMeta = {},
): TopoGraph {
  const nodes: TopoNode[] = [];
  const edges: TopoEdge[] = [];
  const effectivePitch = Math.max(rowPitch, NODE_H + 8);
  let leafCursorY = TOP_MARGIN;
  let maxCol = 0;
  const archBridgedIds = new Set<string>();
  for (const edge of extraEdges) {
    if (edge.archAbove) {
      archBridgedIds.add(edge.fromId);
      archBridgedIds.add(edge.toId);
    }
  }

  function place(spec: TreeNodeSpec, parentId?: string): { y: number; minY: number; maxY: number } {
    if (spec.col > maxCol) maxCol = spec.col;
    const x = MARGIN_X + spec.col * COL_STEP;

    if (!spec.children || spec.children.length === 0) {
      const y = leafCursorY;
      leafCursorY += effectivePitch;
      nodes.push({
        ...spec.node,
        x,
        y,
        w: NODE_W,
        h: NODE_H,
        parentId: parentId ?? spec.node.parentId,
      });
      if (parentId) {
        edges.push({
          id: `${parentId}->${spec.id}`,
          fromId: parentId,
          toId: spec.id,
          label: spec.edgeLabel,
          style: spec.edgeStyle ?? "solid",
          state: spec.edgeState ?? spec.node.state,
        });
      }
      return { y, minY: y, maxY: y };
    }

    const childRanges = spec.children.map((child) => place(child, spec.id));
    const firstChild = childRanges[0]!;
    const lastChild = childRanges[childRanges.length - 1]!;
    const spanRatio = spec.children.length >= 4 ? (viewId === "home" ? 0.28 : 0.34) : 0.5;
    let y = Math.round(firstChild.y + (lastChild.y - firstChild.y) * spanRatio);
    if (archBridgedIds.size > 0 && (archBridgedIds.has(spec.id) || viewId === "home")) {
      y = Math.max(96, y);
    }

    nodes.push({
      ...spec.node,
      x,
      y,
      w: NODE_W,
      h: NODE_H,
      parentId: parentId ?? spec.node.parentId,
    });
    if (parentId) {
      edges.push({
        id: `${parentId}->${spec.id}`,
        fromId: parentId,
        toId: spec.id,
        label: spec.edgeLabel,
        style: spec.edgeStyle ?? "solid",
        state: spec.edgeState ?? spec.node.state,
      });
    }
    return {
      y,
      minY: Math.min(...childRanges.map((r) => r.minY)),
      maxY: Math.max(...childRanges.map((r) => r.maxY)),
    };
  }

  for (let i = 0; i < roots.length; i += 1) {
    if (i > 0) leafCursorY += 16;
    place(roots[i]!);
  }

  for (const extra of extraEdges) {
    edges.push(extra);
  }

  const maxY = nodes.reduce((acc, n) => Math.max(acc, n.y + n.h), TOP_MARGIN + NODE_H);
  const width = MARGIN_X * 2 + maxCol * COL_STEP + NODE_W;
  const height = Math.max(196, maxY + BOTTOM_MARGIN);

  const defaultNode =
    nodes.find((n) => !n.managedFriend && n.state === "outage") ??
    nodes.find((n) => !n.managedFriend && n.state === "degraded") ??
    nodes.find((n) => n.id === preferredDefaultId) ??
    nodes[0];

  return {
    viewId,
    orientation: "horizontal",
    frameTitle: meta.frameTitle,
    title,
    subtitle,
    caption: meta.caption,
    width,
    height,
    columns: meta.columns,
    nodes,
    edges,
    defaultSelectedId: defaultNode?.id ?? preferredDefaultId,
  };
}

export function layoutVerticalBlueprint(spec: VerticalBlueprintSpec): TopoGraph {
  const nodes: TopoNode[] = [];
  const edges: TopoEdge[] = [];
  const tiers: TopoTier[] = [];

  const colCount = Math.max(1, spec.columns.length);
  const colW = colCount >= 5 ? 228 : colCount === 4 ? 248 : 264;
  const colGap = colCount >= 5 ? 12 : 28;
  const gridSpanW = colCount * colW + (colCount - 1) * colGap;
  const width = Math.max(920, MARGIN_X * 2 + gridSpanW);
  const colStartX = Math.round((width - gridSpanW) / 2);
  const cx = Math.round(width / 2);

  // Tier 1: WAN / ONT / CPE
  const t1RuleY = 30;
  const wanY = 44;
  const wanW = 296;
  const wanH = 78;
  tiers.push({
    code: "01",
    label: spec.tierLabels.t1,
    x: MARGIN_X,
    y: 22,
    ruleX: MARGIN_X,
    ruleY: t1RuleY,
  });
  nodes.push({
    ...spec.wanNode,
    x: cx - Math.round(wanW / 2),
    y: wanY,
    w: wanW,
    h: wanH,
  });

  // Tier 2: Boundary PVE / Split Router (optional)
  const tier2 = spec.tier2Nodes ?? [];
  let t2RightMax = cx + Math.round(wanW / 2);
  let gwY = 0;

  if (tier2.length >= 2) {
    const t2W = 258;
    const t2H = 78;
    const t2Gap = 98;
    const totalT2W = t2W * 2 + t2Gap;
    const t2X0 = cx - Math.round(totalT2W / 2);
    const t2X1 = t2X0 + t2W + t2Gap;
    const t2RuleY = 176;
    const t2Y = 190;
    t2RightMax = t2X1 + t2W;

    tiers.push({
      code: "02",
      label: spec.tierLabels.t2 ?? tr("边界虚拟化与分流路由", "Edge Virtualization & Policy Routing"),
      x: MARGIN_X,
      y: 168,
      ruleX: MARGIN_X,
      ruleY: t2RuleY,
    });

    const first = tier2[0]!;
    const second = tier2[1]!;
    nodes.push(
      {
        ...first.node,
        x: t2X0,
        y: t2Y,
        w: t2W,
        h: t2H,
        parentId: spec.wanNode.id,
      },
      {
        ...second.node,
        x: t2X1,
        y: t2Y,
        w: t2W,
        h: t2H,
        parentId: first.node.id,
      },
    );

    edges.push({
      id: `${spec.wanNode.id}->${first.node.id}`,
      fromId: spec.wanNode.id,
      toId: first.node.id,
      label: first.edgeLabel,
      style: first.edgeStyle ?? "solid",
      state: first.edgeState ?? first.node.state,
      routeKind: "verticalStep",
      pillX: Math.round((cx + (t2X0 + t2W / 2)) / 2),
      pillY: 146,
    });

    edges.push({
      id: `${first.node.id}->${second.node.id}`,
      fromId: first.node.id,
      toId: second.node.id,
      label: second.edgeLabel,
      style: second.edgeStyle ?? "solid",
      state: second.edgeState ?? second.node.state,
      routeKind: "horizontal",
      pillX: t2X0 + t2W + Math.round(t2Gap / 2),
      pillY: t2Y + Math.round(t2H / 2),
    });

    gwY = 346;
    edges.push({
      id: `${second.node.id}->${spec.gatewayNode.id}`,
      fromId: second.node.id,
      toId: spec.gatewayNode.id,
      label: spec.tier2ToGatewayEdge?.label,
      style: spec.tier2ToGatewayEdge?.style ?? "solid",
      state: spec.tier2ToGatewayEdge?.state ?? spec.gatewayNode.state,
      routeKind: "verticalStep",
      pillX: Math.round((cx + (t2X1 + t2W / 2)) / 2),
      pillY: 298,
    });
  } else if (tier2.length === 1) {
    const t2W = 296;
    const t2H = 78;
    const t2X = cx - Math.round(t2W / 2);
    const t2RuleY = 176;
    const t2Y = 190;
    t2RightMax = t2X + t2W;

    tiers.push({
      code: "02",
      label: spec.tierLabels.t2 ?? tr("边界分流路由", "Edge Policy Router"),
      x: MARGIN_X,
      y: 168,
      ruleX: MARGIN_X,
      ruleY: t2RuleY,
    });

    const single = tier2[0]!;
    nodes.push({
      ...single.node,
      x: t2X,
      y: t2Y,
      w: t2W,
      h: t2H,
      parentId: spec.wanNode.id,
    });

    edges.push({
      id: `${spec.wanNode.id}->${single.node.id}`,
      fromId: spec.wanNode.id,
      toId: single.node.id,
      label: single.edgeLabel,
      style: single.edgeStyle ?? "solid",
      state: single.edgeState ?? single.node.state,
      routeKind: "verticalDirect",
      pillX: cx,
      pillY: 152,
    });

    gwY = 346;
    edges.push({
      id: `${single.node.id}->${spec.gatewayNode.id}`,
      fromId: single.node.id,
      toId: spec.gatewayNode.id,
      label: spec.tier2ToGatewayEdge?.label,
      style: spec.tier2ToGatewayEdge?.style ?? "solid",
      state: spec.tier2ToGatewayEdge?.state ?? spec.gatewayNode.state,
      routeKind: "verticalDirect",
      pillX: cx,
      pillY: 300,
    });
  } else {
    gwY = 190;
    edges.push({
      id: `${spec.wanNode.id}->${spec.gatewayNode.id}`,
      fromId: spec.wanNode.id,
      toId: spec.gatewayNode.id,
      label: spec.tier2ToGatewayEdge?.label,
      style: spec.tier2ToGatewayEdge?.style ?? "solid",
      state: spec.tier2ToGatewayEdge?.state ?? spec.gatewayNode.state,
      routeKind: "verticalDirect",
      pillX: cx,
      pillY: 152,
    });
  }

  // Tier 3: Core Gateway
  const gwW = 296;
  const gwH = 78;
  const gwRuleY = gwY - 12;
  tiers.push({
    code: tier2.length > 0 ? "03" : "02",
    label: spec.tierLabels.t3,
    x: MARGIN_X,
    y: gwRuleY - 8,
    ruleX: MARGIN_X,
    ruleY: gwRuleY,
    focal: true,
  });

  nodes.push({
    ...spec.gatewayNode,
    x: cx - Math.round(gwW / 2),
    y: gwY,
    w: gwW,
    h: gwH,
    parentId: tier2.length > 0 ? tier2[tier2.length - 1]!.node.id : spec.wanNode.id,
  });

  // WAN2 bypass conduit cleanly down the right flank
  if (spec.bypassEdge) {
    const bypassX = Math.max(cx + Math.round(wanW / 2) + 88, t2RightMax + 96);
    edges.push({
      id: `${spec.wanNode.id}->${spec.gatewayNode.id}-wan2`,
      fromId: spec.wanNode.id,
      toId: spec.gatewayNode.id,
      label: spec.bypassEdge.label,
      style: spec.bypassEdge.style ?? "dashed",
      state: spec.bypassEdge.state ?? spec.wanNode.state,
      secondary: true,
      routeKind: "verticalBypassRight",
      bypassX,
      pillX: bypassX,
      pillY: Math.round((wanY + wanH / 2 + gwY + gwH / 2) / 2),
    });
  }

  // Tier 4: Distribution Bus + Column Primary Nodes (header above busY to prevent collision)
  const gwBottom = gwY + gwH;
  const t4LabelY = gwBottom + 20;
  const t4RuleY = gwBottom + 29;
  const busY = gwBottom + 50;
  const t4Y = busY + 54;
  const t4H = 78;
  tiers.push({
    code: tier2.length > 0 ? "04" : "03",
    label: spec.tierLabels.t4,
    x: MARGIN_X,
    y: t4LabelY,
    ruleX: MARGIN_X,
    ruleY: t4RuleY,
  });

  const t5RuleY = t4Y + t4H + 24;
  const t5StartY = t5RuleY + 42;
  const t5HeaderX = colStartX + 14;
  const hasTier5 = spec.columns.some((c) => (c.children?.length ?? 0) > 0);
  if (hasTier5 && spec.tierLabels.t5) {
    tiers.push({
      code: tier2.length > 0 ? "05" : "04",
      label: spec.tierLabels.t5,
      x: t5HeaderX,
      y: t5RuleY - 8,
      ruleX: t5HeaderX,
      ruleY: t5RuleY,
    });
  }

  const childH = 78;
  const childGapY = 44;
  let maxBottomY = t4Y + t4H;

  spec.columns.forEach((col, colIdx) => {
    const colX = colStartX + colIdx * (colW + colGap);
    nodes.push({
      ...col.primary,
      x: colX,
      y: t4Y,
      w: colW,
      h: t4H,
      parentId: spec.gatewayNode.id,
    });

    edges.push({
      id: `${spec.gatewayNode.id}->${col.primary.id}`,
      fromId: spec.gatewayNode.id,
      toId: col.primary.id,
      label: col.primaryEdgeLabel,
      style: col.primaryEdgeStyle ?? "solid",
      state: col.primaryEdgeState ?? col.primary.state,
      routeKind: "verticalBus",
      busY,
      pillX: colX + Math.round(colW / 2),
      pillY: busY + 28,
    });

    const branches = col.children ?? [];
    if (branches.length === 0) return;

    const spineX = colX + 6;
    const childX = colX + 14;
    const childW = colW - 14;
    let curY = t5StartY;

    for (const branch of branches) {
      const chY = curY;
      nodes.push({
        ...branch.node,
        x: childX,
        y: chY,
        w: childW,
        h: childH,
        parentId: col.primary.id,
      });

      const entryY = chY - 19;
      const chCenterX = childX + Math.round(childW / 2);
      edges.push({
        id: `${col.primary.id}->${branch.node.id}`,
        fromId: col.primary.id,
        toId: branch.node.id,
        label: branch.edgeLabel,
        style: branch.edgeStyle ?? "solid",
        state: branch.edgeState ?? branch.node.state,
        routeKind: "verticalSpineChild",
        spineX,
        pillX: Math.round((spineX + 14 + childX + childW) / 2) - 4,
        pillY: entryY,
      });

      curY += childH + childGapY;
      maxBottomY = Math.max(maxBottomY, chY + childH);

      let prevGrandId = branch.node.id;
      let prevGrandBottom = chY + childH;
      for (const gc of branch.grandchildren ?? []) {
        const gcY = curY;
        nodes.push({
          ...gc.node,
          x: childX,
          y: gcY,
          w: childW,
          h: childH,
          parentId: prevGrandId,
        });

        edges.push({
          id: `${prevGrandId}->${gc.node.id}`,
          fromId: prevGrandId,
          toId: gc.node.id,
          label: gc.edgeLabel,
          style: gc.edgeStyle ?? "dashed",
          state: gc.edgeState ?? gc.node.state,
          routeKind: "verticalDirect",
          pillX: chCenterX,
          pillY: Math.round((prevGrandBottom + gcY) / 2),
        });

        prevGrandId = gc.node.id;
        prevGrandBottom = gcY + childH;
        curY += childH + childGapY;
        maxBottomY = Math.max(maxBottomY, gcY + childH);
      }
    }
  });

  const height = Math.max(320, maxBottomY + BOTTOM_MARGIN);
  const defaultNode =
    nodes.find((n) => !n.managedFriend && n.state === "outage") ??
    nodes.find((n) => !n.managedFriend && n.state === "degraded") ??
    nodes.find((n) => n.id === spec.defaultSelectedId) ??
    nodes[0];

  return {
    viewId: spec.viewId,
    orientation: "vertical",
    frameTitle: spec.frameTitle,
    title: spec.title,
    subtitle: spec.subtitle,
    caption: spec.caption,
    width,
    height,
    tiers,
    nodes,
    edges,
    defaultSelectedId: defaultNode?.id ?? spec.defaultSelectedId,
  };
}

export function renderNodeIconSvg(kind: TopoNodeKind, cx: number, cy: number, scale = 1): string {
  const s = `stroke="currentColor" stroke-width="1.65" stroke-linecap="round" stroke-linejoin="round" fill="none"`;
  const inner = (() => {
    switch (kind) {
      case "internet":
        return `<circle cx="10" cy="10" r="8" ${s}/><path d="M2 10h16M10 2a12 12 0 0 1 0 16M10 2a12 12 0 0 0 0 16" ${s}/>`;
      case "edge":
      case "cloud":
        return `<path d="M5.5 16h9.5a3.5 3.5 0 0 0 .4-6.98A5 5 0 0 0 5.6 8.2 3.2 3.2 0 0 0 5.5 16Z" ${s}/>`;
      case "router":
      case "gateway":
      case "site":
        return `<rect x="2" y="5" width="16" height="10" rx="2.5" ${s}/><path d="M6 10h.01M10 10h.01M14 10h4M6 5V2.5M14 5V2.5" ${s}/>`;
      case "switch":
        return `<rect x="2" y="6" width="16" height="8" rx="2" ${s}/><path d="M5 10h2M9 10h2M13 10h2" ${s}/>`;
      case "ap":
      case "ap-group":
        return `<path d="M4.5 12.5a8 8 0 0 1 11 0M7 15a4.5 4.5 0 0 1 6 0" ${s}/><circle cx="10" cy="17" r="1.3" fill="currentColor"/><path d="M2.2 10a11 11 0 0 1 15.6 0" ${s}/>`;
      case "nas":
      case "backup":
        return `<rect x="3" y="2.5" width="14" height="15" rx="2.5" ${s}/><path d="M3 8h14M3 13h14M6.5 5.2h.01M6.5 10.5h.01M6.5 15.3h.01" ${s}/>`;
      case "pve":
      case "cluster":
        return `<rect x="2.5" y="3" width="15" height="6" rx="1.5" ${s}/><rect x="2.5" y="11" width="15" height="6" rx="1.5" ${s}/><path d="M6 6h.01M6 14h.01" ${s}/>`;
      case "service":
        return `<polygon points="10,2 17,6 17,14 10,18 3,14 3,6" ${s}/><circle cx="10" cy="10" r="2.2" ${s}/>`;
      case "power":
        return `<path d="M11 2 4.5 11H10l-1 7 6.5-9H10l1-7z" ${s}/>`;
      case "camera":
        return `<rect x="2" y="5.5" width="11.5" height="9" rx="2" ${s}/><path d="m13.5 8.5 4.5-2.5v8l-4.5-2.5z" ${s}/>`;
      case "runner":
        return `<polyline points="4 6 8.5 10 4 14" ${s}/><line x1="10.5" y1="14" x2="16" y2="14" ${s}/>`;
    }
  })();
  return `<g transform="translate(${cx - 10 * scale},${cy - 10 * scale}) scale(${scale})">${inner}</g>`;
}

export function renderKindIconHtml(kind: TopoNodeKind): string {
  return `<svg class="inspector-icon" width="20" height="20" viewBox="0 0 24 24" aria-hidden="true">${renderNodeIconSvg(kind, 12, 12)}</svg>`;
}

function collectLineageIds(
  selectedId: string | null,
  nodesById: Map<string, TopoNode>,
  edges: TopoEdge[],
): { activeNodes: Set<string>; activeEdges: Set<string> } {
  const activeNodes = new Set<string>();
  const activeEdges = new Set<string>();
  if (!selectedId || !nodesById.has(selectedId)) {
    return { activeNodes, activeEdges };
  }
  let cur: string | undefined = selectedId;
  const guard = new Set<string>();
  while (cur && !guard.has(cur)) {
    guard.add(cur);
    activeNodes.add(cur);
    const n = nodesById.get(cur);
    if (!n?.parentId) break;
    const edge = edges.find((e) => e.fromId === n.parentId && e.toId === cur && !e.secondary);
    if (edge) activeEdges.add(edge.id);
    cur = n.parentId;
  }
  for (const e of edges) {
    if (e.fromId === selectedId || (e.toId === selectedId && e.secondary)) {
      activeEdges.add(e.id);
      activeNodes.add(e.fromId);
      activeNodes.add(e.toId);
    }
  }
  return { activeNodes, activeEdges };
}

function markerVariantForEdge(e: TopoEdge, isActive: boolean): "accent" | "ok" | "warn" | "bad" | "muted" {
  if (isActive) return "accent";
  if (e.style === "dashed" && e.state !== "outage" && e.state !== "degraded") return "muted";
  if (e.state === "outage") return "bad";
  if (e.state === "degraded") return "warn";
  if (e.state === "operational") return "ok";
  return "muted";
}

function buildRoundedVerticalPath(points: Array<[number, number]>, rMax = 8): string {
  if (points.length < 2) return "";
  if (points.length === 2) {
    return `M ${points[0]![0]} ${points[0]![1]} L ${points[1]![0]} ${points[1]![1]}`;
  }
  const segs: string[] = [`M ${points[0]![0]} ${points[0]![1]}`];
  for (let i = 1; i < points.length - 1; i += 1) {
    const [px, py] = points[i - 1]!;
    const [cx, cy] = points[i]!;
    const [nx, ny] = points[i + 1]!;
    const dx1 = cx - px;
    const dy1 = cy - py;
    const dx2 = nx - cx;
    const dy2 = ny - cy;
    const len1 = Math.hypot(dx1, dy1);
    const len2 = Math.hypot(dx2, dy2);
    const r = Math.min(rMax, len1 / 2, len2 / 2);
    if (r < 1.5 || (dx1 === 0 && dx2 === 0) || (dy1 === 0 && dy2 === 0)) {
      segs.push(`L ${cx} ${cy}`);
      continue;
    }
    const sx = cx - Math.round((dx1 / len1) * r);
    const sy = cy - Math.round((dy1 / len1) * r);
    const ex = cx + Math.round((dx2 / len2) * r);
    const ey = cy + Math.round((dy2 / len2) * r);
    segs.push(`L ${sx} ${sy} Q ${cx} ${cy} ${ex} ${ey}`);
  }
  const last = points[points.length - 1]!;
  segs.push(`L ${last[0]} ${last[1]}`);
  return segs.join(" ");
}

export function renderTopologySvg(graph: TopoGraph, selectedId: string | null, zoom: TopoZoom): string {
  const nodesById = new Map(graph.nodes.map((n) => [n.id, n]));
  const hasSelection = Boolean(selectedId && nodesById.has(selectedId));
  const { activeNodes, activeEdges } = collectLineageIds(selectedId, nodesById, graph.edges);
  const safeId = graph.viewId.replace(/[^a-zA-Z0-9_-]/g, "_");
  const gridId = `bp-${safeId}-grid`;

  const fanOutCountByFrom = new Map<string, number>();
  for (const edge of graph.edges) {
    fanOutCountByFrom.set(edge.fromId, (fanOutCountByFrom.get(edge.fromId) ?? 0) + 1);
  }

  const markerColors: Array<{ key: "accent" | "ok" | "warn" | "bad" | "muted"; cls: string }> = [
    { key: "accent", cls: "bp-marker-accent" },
    { key: "ok", cls: "bp-marker-ok" },
    { key: "warn", cls: "bp-marker-warn" },
    { key: "bad", cls: "bp-marker-bad" },
    { key: "muted", cls: "bp-marker-muted" },
  ];

  const nodeClipDefs = graph.nodes
    .map(
      (n, idx) =>
        `<clipPath id="bp-${safeId}-node-clip-${idx}"><rect x="${n.x + 2}" y="${n.y + 1}" width="${Math.max(0, n.w - 4)}" height="${Math.max(0, n.h - 2)}" rx="8" /></clipPath>`,
    )
    .join("");

  const defsSvg = `
    <defs>
      <pattern id="${gridId}" width="24" height="24" patternUnits="userSpaceOnUse">
        <circle cx="1" cy="1" r="1" class="bp-grid-dot" />
      </pattern>
      ${markerColors
        .map(
          (m) => `
        <marker id="bp-${safeId}-arrow-${m.key}" viewBox="0 0 8 8" refX="6.5" refY="4" markerWidth="8" markerHeight="8" markerUnits="userSpaceOnUse" orient="auto">
          <path d="M 1.5 1 L 6.5 4 L 1.5 7" class="bp-marker-path ${m.cls}" />
        </marker>`,
        )
        .join("")}
      ${nodeClipDefs}
    </defs>
  `;

  let headersSvg = "";
  let tierLabelsSvg = "";
  if (graph.orientation === "vertical" && graph.tiers && graph.tiers.length > 0) {
    headersSvg = graph.tiers
      .map((t) => {
        const focalCls = t.focal ? "is-focal" : "";
        return `<line class="bp-col-rule bp-tier-rule ${focalCls}" x1="${t.ruleX}" y1="${t.ruleY}" x2="${graph.width - MARGIN_X}" y2="${t.ruleY}" />`;
      })
      .join("");
    tierLabelsSvg = graph.tiers
      .map((t) => {
        const focalCls = t.focal ? "is-focal" : "";
        const titleStr = `${t.code} · ${t.label}`;
        const bgW = Math.ceil(estimateSvgTextWidth(titleStr, 11.5)) + 8;
        return `
          <g class="bp-tier-head">
            <rect class="bp-tier-label-bg" x="${t.x - 4}" y="${t.y - 11.5}" width="${bgW}" height="15.5" rx="3" />
            <text class="bp-col-title ${focalCls}" x="${t.x}" y="${t.y}">${esc(titleStr)}</text>
          </g>
        `;
      })
      .join("");
  } else {
    const presentCols = new Set(graph.nodes.map((n) => Math.round((n.x - MARGIN_X) / COL_STEP)));
    headersSvg = (graph.columns ?? [])
      .filter((c) => presentCols.has(c.col))
      .map((c) => {
        const colX = MARGIN_X + c.col * COL_STEP;
        const focalCls = c.focal ? "is-focal" : "";
        return `
          <g class="bp-col-head">
            <text class="bp-col-title ${focalCls}" x="${colX}" y="27">${esc(`${c.code} · ${c.label}`)}</text>
            <line class="bp-col-rule ${focalCls}" x1="${colX}" y1="37" x2="${colX + NODE_W}" y2="37" />
          </g>
        `;
      })
      .join("");
  }

  const edgePaths: string[] = [];
  const edgePills: string[] = [];

  for (const e of graph.edges) {
    const from = nodesById.get(e.fromId);
    const to = nodesById.get(e.toId);
    if (!from || !to) continue;

    const isActive = activeEdges.has(e.id);
    const isDim = hasSelection && !isActive;
    const markerKey = markerVariantForEdge(e, isActive);

    let dPath = "";
    let lx = 0;
    let ly = 0;
    let maxPill = 96;

    if (e.routeKind === "verticalBypassRight") {
      const x1 = from.x + from.w;
      const y1 = Math.round(from.y + from.h / 2);
      const bx = e.bypassX ?? Math.max(from.x + from.w, to.x + to.w) + 84;
      const x2 = to.x + to.w + 4;
      const y2 = Math.round(to.y + to.h / 2);
      dPath = buildRoundedVerticalPath(
        [
          [x1, y1],
          [bx, y1],
          [bx, y2],
          [x2, y2],
        ],
        10,
      );
      lx = e.pillX ?? bx;
      ly = e.pillY ?? Math.round((y1 + y2) / 2);
      maxPill = 98;
    } else if (e.routeKind === "verticalStep") {
      const x1 = Math.round(from.x + from.w / 2);
      const y1 = from.y + from.h;
      const x2 = Math.round(to.x + to.w / 2);
      const y2 = to.y - 4;
      const midY = e.pillY ?? Math.round((y1 + y2) / 2);
      dPath = buildRoundedVerticalPath(
        [
          [x1, y1],
          [x1, midY],
          [x2, midY],
          [x2, y2],
        ],
        9,
      );
      lx = e.pillX ?? Math.round((x1 + x2) / 2);
      ly = midY;
      maxPill = Math.max(66, Math.abs(x2 - x1) - 12);
    } else if (e.routeKind === "verticalBus") {
      const x1 = Math.round(from.x + from.w / 2);
      const y1 = from.y + from.h;
      const x2 = Math.round(to.x + to.w / 2);
      const y2 = to.y - 4;
      const busY = e.busY ?? y1 + 32;
      dPath = buildRoundedVerticalPath(
        [
          [x1, y1],
          [x1, busY],
          [x2, busY],
          [x2, y2],
        ],
        8,
      );
      lx = e.pillX ?? x2;
      ly = e.pillY ?? busY + 26;
      maxPill = 104;
    } else if (e.routeKind === "verticalSpineChild") {
      const spineX = e.spineX ?? from.x + 8;
      const y1 = from.y + from.h;
      const entryY = e.pillY ?? to.y - 17;
      const x2 = Math.round(to.x + to.w / 2);
      const y2 = to.y - 4;
      dPath = buildRoundedVerticalPath(
        [
          [spineX, y1],
          [spineX, entryY],
          [x2, entryY],
          [x2, y2],
        ],
        6,
      );
      lx = e.pillX ?? Math.round((spineX + 14 + to.x + to.w) / 2);
      ly = entryY;
      maxPill = Math.max(58, to.x + to.w - (spineX + 16));
    } else if (e.routeKind === "verticalDirect") {
      const x1 = Math.round(from.x + from.w / 2);
      const y1 = from.y + from.h;
      const x2 = Math.round(to.x + to.w / 2);
      const y2 = to.y - 4;
      dPath = `M ${x1} ${y1} L ${x2} ${y2}`;
      lx = e.pillX ?? Math.round((x1 + x2) / 2);
      ly = e.pillY ?? Math.round((y1 + y2) / 2);
      maxPill = 112;
    } else if (e.archAbove) {
      const x1 = Math.round(from.x + from.w / 2);
      const y1 = from.y;
      const x2 = Math.round(to.x + to.w / 2);
      const y2 = to.y - 4;
      const busY = Math.max(52, Math.min(from.y, to.y) - 28);
      const r = Math.min(10, Math.max(4, Math.min(Math.abs(y1 - busY), Math.abs(to.y - busY)) / 2));
      dPath = `M ${x1} ${y1} V ${busY + r} Q ${x1} ${busY} ${x1 + r} ${busY} H ${x2 - r} Q ${x2} ${busY} ${x2} ${busY + r} V ${y2}`;
      lx = Math.round((x1 + x2) / 2);
      ly = busY;
      maxPill = Math.max(64, Math.abs(x2 - x1) - 40);
    } else if (graph.orientation === "vertical" && Math.abs(from.y - to.y) <= 6) {
      const x1 = from.x + from.w;
      const y1 = Math.round(from.y + from.h / 2);
      const x2 = to.x - 4;
      const y2 = Math.round(to.y + to.h / 2);
      dPath = `M ${x1} ${y1} L ${x2} ${y2}`;
      lx = e.pillX ?? Math.round((x1 + x2) / 2);
      ly = e.pillY ?? y1;
      maxPill = Math.max(52, x2 - x1 - 12);
    } else {
      const x1 = from.x + from.w;
      const y1 = Math.round(from.y + from.h / 2);
      const x2 = to.x;
      const y2 = Math.round(to.y + to.h / 2);
      const xEnd = x2 - 4;
      const gap = Math.max(40, xEnd - x1);
      const siblings = fanOutCountByFrom.get(e.fromId) ?? 1;

      if (Math.abs(y2 - y1) <= 2 && siblings <= 1) {
        dPath = `M ${x1} ${y1} L ${xEnd} ${y2}`;
        lx = Math.round((x1 + xEnd) / 2);
        ly = y1 - 15;
        maxPill = Math.max(52, gap - 12);
      } else {
        const bx = x1 + 16;
        if (Math.abs(y2 - y1) <= 2) {
          dPath = `M ${x1} ${y1} L ${xEnd} ${y2}`;
        } else {
          const dir = y2 > y1 ? 1 : -1;
          const r = Math.min(10, Math.abs(y2 - y1) / 2, Math.max(4, bx - x1 - 4), Math.max(4, xEnd - bx - 4));
          dPath = `M ${x1} ${y1} H ${bx - r} Q ${bx} ${y1} ${bx} ${y1 + dir * r} V ${y2 - dir * r} Q ${bx} ${y2} ${bx + r} ${y2} H ${xEnd}`;
        }
        const safeStart = bx + 12;
        const safeEnd = xEnd - 6;
        lx = Math.round((safeStart + safeEnd) / 2);
        ly = y2;
        maxPill = Math.max(44, safeEnd - safeStart - 2);
      }
    }

    const classes = [
      "topo-edge",
      `topo-edge-state-${e.state}`,
      e.style === "dashed" ? "topo-edge-dashed" : "",
      e.secondary ? "topo-edge-secondary" : "",
      isActive ? "topo-edge-active" : "",
      isDim ? "topo-edge-dim" : "",
    ]
      .filter(Boolean)
      .join(" ");

    edgePaths.push(`<path class="${classes}" d="${dPath}" marker-end="url(#bp-${safeId}-arrow-${markerKey})" />`);

    if (e.label) {
      const labelDisplay = truncateSvgText(e.label, maxPill - 10, 9.5, true);
      const pillW = Math.min(maxPill, Math.max(38, Math.round(estimateSvgTextWidth(labelDisplay, 9.5, true) + 12)));
      edgePills.push(`
        <g class="topo-edge-pill-group ${isDim ? "is-dimmed" : ""} ${isActive ? "is-active" : ""}">
          <rect class="topo-edge-pill" x="${lx - pillW / 2}" y="${ly - 9.5}" width="${pillW}" height="19" rx="9.5" />
          <text class="topo-edge-label" x="${lx}" y="${ly + 3.4}" text-anchor="middle">${esc(labelDisplay)}</text>
        </g>
      `);
    }
  }
  const edgeSvg = `<g class="topo-edges-paths">${edgePaths.join("")}</g><g class="topo-edges-pills">${edgePills.join("")}</g>`;

  const nodeSvg = graph.nodes
    .map((n, idx) => {
      const selected = n.id === selectedId;
      const dimmed = hasSelection && !activeNodes.has(n.id);
      const dotState = n.managedFriend ? "neutral" : n.state;
      const clipId = `bp-${safeId}-node-clip-${idx}`;
      const alertRing =
        !n.managedFriend && (n.state === "outage" || n.state === "degraded")
          ? `<circle class="topo-status-halo topo-status-halo-${n.state}" cx="${n.x + 15}" cy="${n.y + 16}" r="7.2" />`
          : "";

      let badgeSvg = "";
      let badgeW = 0;
      if (n.badgeText) {
        const pillLabel = truncateSvgText(n.badgeText, 58, 9.4);
        badgeW = Math.max(30, Math.min(72, Math.round(estimateSvgTextWidth(pillLabel, 9.4) + 14)));
        const bx = n.x + n.w - badgeW - 8;
        const by = n.y + 7;
        badgeSvg = `
          <rect class="topo-node-badge topo-node-badge-${dotState}" x="${bx}" y="${by}" width="${badgeW}" height="18" rx="9" />
          <text class="topo-node-badge-text topo-node-badge-text-${dotState}" x="${bx + badgeW / 2}" y="${by + 12.2}" text-anchor="middle">${esc(pillLabel)}</text>
        `;
      }

      const maxLabelPx = n.w - 44 - (badgeW > 0 ? badgeW + 14 : 12);
      const maxSubPx = n.w - 26;
      const titleText = truncateSvgText(n.label, maxLabelPx, 12.2);
      const line2Source =
        n.assetId && !n.sublabel.includes(n.assetId)
          ? `${n.assetId} · ${n.sublabel}`
          : n.sublabel;
      const line2Text = truncateSvgText(line2Source, maxSubPx, n.detailLine ? 9.8 : 10.6, true);
      const line3Text = n.detailLine ? truncateSvgText(n.detailLine, maxSubPx, 9.8, true) : "";

      const headVariant =
        !n.managedFriend && (n.state === "outage" || n.state === "degraded")
          ? n.state
          : n.focal
            ? "focal"
            : "default";

      const classes = [
        "topo-node",
        `topo-state-${n.state}`,
        n.focal ? "is-focal" : "",
        selected ? "is-selected" : "",
        dimmed ? "is-dimmed" : "",
        n.managedFriend ? "is-friend" : "",
      ]
        .filter(Boolean)
        .join(" ");

      const bodySvg = line3Text
        ? `
          <text class="topo-node-sub bp-node-asset-line" x="${n.x + 13}" y="${n.y + 49}">${esc(line2Text)}</text>
          <text class="topo-node-sub bp-node-detail-line" x="${n.x + 13}" y="${n.y + 66}">${esc(line3Text)}</text>
        `
        : `<text class="topo-node-sub" x="${n.x + 13}" y="${n.y + 56}">${esc(line2Text)}</text>`;

      return `
        <g class="${classes}" data-topo-node="${esc(n.id)}" tabindex="0" role="button" aria-pressed="${selected ? "true" : "false"}" aria-label="${esc(`${n.label} ${infraStateLabel(n.state)}`)}">
          <title>${esc(`${n.assetId ? `[${n.assetId}] ` : ""}${n.label}${n.sublabel ? ` (${n.sublabel})` : ""}${n.detailLine ? ` · ${n.detailLine}` : ""} · ${infraStateLabel(n.state)}`)}</title>
          <rect class="topo-node-box" x="${n.x}" y="${n.y}" width="${n.w}" height="${n.h}" rx="10" />
          <rect class="bp-node-head bp-node-head-${headVariant}" x="${n.x + 1}" y="${n.y + 1}" width="${n.w - 2}" height="31" rx="9" />
          <rect class="bp-node-head bp-node-head-${headVariant}" x="${n.x + 1}" y="${n.y + 20}" width="${n.w - 2}" height="12" />
          <line class="bp-node-divider bp-node-divider-${headVariant}" x1="${n.x + 1}" y1="${n.y + 32}" x2="${n.x + n.w - 1}" y2="${n.y + 32}" />
          <g clip-path="url(#${clipId})">
            ${alertRing}
            <circle class="topo-status-dot topo-dot-${dotState}" cx="${n.x + 15}" cy="${n.y + 16}" r="4" />
            <g class="topo-icon-fg bp-node-icon-${headVariant}">${renderNodeIconSvg(n.kind, n.x + 29, n.y + 16, 0.7)}</g>
            <text class="topo-node-title bp-node-title-${headVariant}" x="${n.x + 41}" y="${n.y + 20.5}">${esc(titleText)}</text>
            ${badgeSvg}
            ${bodySvg}
          </g>
        </g>
      `;
    })
    .join("");

  const svgBody = `
    ${defsSvg}
    <rect x="0" y="0" width="${graph.width}" height="${graph.height}" fill="url(#${gridId})" />
    <g class="bp-columns-layer">${headersSvg}</g>
    <g class="topo-edges-layer">${edgeSvg}</g>
    ${tierLabelsSvg ? `<g class="bp-tier-labels-layer">${tierLabelsSvg}</g>` : ""}
    <g class="topo-nodes-layer">${nodeSvg}</g>
  `;

  if (zoom === "fit") {
    const minReadableRatio = graph.orientation === "vertical" ? 0.86 : 0.78;
    const minReadableWidth = graph.width > 1100 ? Math.round(graph.width * minReadableRatio) : 0;
    const styleParts = [`max-width:${graph.width}px`];
    if (minReadableWidth > 0) styleParts.push(`min-width:${minReadableWidth}px`);
    return `<svg class="topo-svg topo-svg-fit" viewBox="0 0 ${graph.width} ${graph.height}" preserveAspectRatio="xMidYMin meet" style="${styleParts.join(";")}" role="img" aria-label="${esc(graph.title)}">${svgBody}</svg>`;
  }
  const renderWidth = Math.round(graph.width * zoom);
  return `<svg class="topo-svg" viewBox="0 0 ${graph.width} ${graph.height}" preserveAspectRatio="xMidYMin meet" width="${renderWidth}" style="width:${renderWidth}px;min-width:${renderWidth}px" role="img" aria-label="${esc(graph.title)}">${svgBody}</svg>`;
}

export function renderBlueprintInspector(
  node: TopoNode | undefined,
  graph: TopoGraph,
  opts: { emptyHint?: string; showCloseBtn?: boolean; drawerMode?: boolean } = {},
): string {
  const closeBtnHtml = opts.showCloseBtn
    ? `<button type="button" class="btn btn-sm inspector-close-btn" data-inspector-close="1" aria-label="${esc(tr("收起节点详情面板", "Close node details"))}">${esc(tr("收起", "Close"))}</button>`
    : "";
  const asideCls = opts.drawerMode ? "topo-inspector topo-inspector-drawer" : "topo-inspector";

  if (!node) {
    return `
      <aside class="${asideCls}" aria-label="${esc(tr("节点属性详情", "Node properties"))}">
        ${closeBtnHtml ? `<div class="inspector-drawer-bar">${closeBtnHtml}</div>` : ""}
        <p class="home-empty-hint">${esc(opts.emptyHint ?? tr("未选中节点", "No node selected"))}</p>
      </aside>
    `;
  }

  const kvItems: Array<{ k: string; v: string; mono?: boolean }> = [];
  if (node.assetId) kvItems.push({ k: tr("资产编码", "Asset ID"), v: node.assetId, mono: true });
  if (node.model) kvItems.push({ k: tr("型号 / 规格", "Model / Spec"), v: node.model });
  if (node.ip) kvItems.push({ k: tr("节点地址", "Address"), v: node.ip, mono: true });
  if (typeof node.latencyMs === "number") kvItems.push({ k: tr("实时探测延迟", "Probe Latency"), v: `${node.latencyMs} ms`, mono: true });
  if (node.version) kvItems.push({ k: tr("系统 / 固件", "OS / Firmware"), v: `v${node.version}`, mono: true });
  if (node.uplinkLabel) kvItems.push({ k: tr("上联路径", "Uplink"), v: node.uplinkLabel });
  for (const m of node.metrics ?? []) {
    kvItems.push({ k: m.label, v: m.value, mono: true });
  }

  const kvHtml =
    kvItems.length > 0
      ? `<dl class="inspector-kv">${kvItems
          .map(
            (item) => `
          <div class="inspector-kv-row">
            <dt>${esc(item.k)}</dt>
            <dd class="${item.mono ? "mono" : ""}">${esc(item.v)}</dd>
          </div>`,
          )
          .join("")}</dl>`
      : "";

  const normalizedChildren: TopoInspectorChild[] =
    node.inspectorChildren && node.inspectorChildren.length > 0
      ? node.inspectorChildren
      : (node.children ?? []).map((c) => ({
          name: c.name,
          sub: `${c.model}${c.ip ? ` · ${c.ip}` : ""}`,
          state: deviceStatusToHealth(c.status, node.managedFriend),
          badgeText: unifiStatusZh(c.status),
        }));

  const childrenHtml =
    normalizedChildren.length > 0
      ? `
      <div class="inspector-children-wrap">
        <div class="inspector-children-head">
          <span>${esc(tr("关联 / 下联节点", "Downstream / Linked Nodes"))}</span>
          <span class="badge badge-neutral">${normalizedChildren.filter((c) => c.state === "operational").length}/${normalizedChildren.length} ${esc(tr("正常", "OK"))}</span>
        </div>
        <ul class="inspector-children-list">
          ${normalizedChildren
            .map(
              (c) => `
              <li>
                <div class="inspector-child-main">
                  <span class="status-dot status-${esc(c.state)}"></span>
                  <div class="inspector-child-name">
                    <strong>${esc(c.name)}</strong>
                    ${c.sub ? `<span class="mono">${esc(c.sub)}</span>` : ""}
                  </div>
                </div>
                <span class="badge ${c.state === "operational" ? "badge-ok" : c.state === "unknown" ? "badge-neutral" : badgeClassForState(c.state)}">${esc(c.badgeText ?? infraStateLabel(c.state))}</span>
              </li>`,
            )
            .join("")}
        </ul>
      </div>`
      : "";

  const actionBtns: string[] = [];
  if (node.expandGroupId) {
    actionBtns.push(
      `<button type="button" class="btn btn-primary btn-sm inspector-drill-btn" data-toggle-ap-group="${esc(node.expandGroupId)}">${esc(node.isExpanded ? tr("折叠本组 AP 节点", "Collapse AP Group") : tr("就地展开本组 AP 详图", "Expand AP Group"))}</button>`,
    );
  }
  if (node.targetSiteTab && node.targetSiteTab !== graph.viewId) {
    actionBtns.push(
      `<button type="button" class="btn btn-primary btn-sm inspector-drill-btn" data-jump-tab="${esc(node.targetSiteTab)}">${esc(tr(`进入 ${node.label} 拓扑详图 →`, `Open ${node.label} Topology →`))}</button>`,
    );
  } else if (node.jumpRegionId) {
    actionBtns.push(
      `<button type="button" class="btn btn-sm inspector-drill-btn" data-jump-region="${esc(node.jumpRegionId)}">${esc(tr("定位下方对应服务卡片 ↓", "Jump to Service Card ↓"))}</button>`,
    );
  }

  const badgeHtml = node.managedFriend
    ? `<span class="badge badge-neutral">${esc(infraStateLabel(node.state))}</span>`
    : `<span class="badge ${badgeClassForState(node.state)}">${esc(infraStateLabel(node.state))}</span>`;

  return `
    <aside class="${asideCls}" aria-label="${esc(tr("选中节点详情", "Selected node details"))}">
      <div class="inspector-head">
        <div class="inspector-title-wrap">
          <span class="inspector-icon-badge inspector-icon-${esc(node.managedFriend ? "unknown" : node.state)}">${renderKindIconHtml(node.kind)}</span>
          <div>
            <h3>${esc(node.label)}</h3>
            ${node.roleBadge ? `<span class="inspector-role">${esc(node.roleBadge)}</span>` : ""}
          </div>
        </div>
        <div class="inspector-head-actions">
          ${badgeHtml}
          ${closeBtnHtml}
        </div>
      </div>
      ${node.summary ? `<p class="inspector-summary">${esc(node.summary)}</p>` : ""}
      ${actionBtns.length > 0 ? `<div class="inspector-actions">${actionBtns.join("")}</div>` : ""}
      ${kvHtml}
      ${childrenHtml}
    </aside>
  `;
}

export function renderBlueprintFrameHeader(frameTitle: string, actionsHtml = ""): string {
  return `
    <div class="blueprint-frame__bar">
      <div class="blueprint-frame__title">
        <svg class="blueprint-frame__icon" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
          <path d="M22 12h-4l-3 9L9 3l-3 9H2" />
        </svg>
        <span>${esc(frameTitle)}</span>
      </div>
      <div class="blueprint-frame__right">
        <div class="blueprint-frame__legend" aria-hidden="true">
          <span><i class="blueprint-dot blueprint-dot--accent"></i>${esc(tr("主控制链路", "Primary Path"))}</span>
          <span><i class="blueprint-dot blueprint-dot--ok"></i>${esc(tr("运行正常", "Operational"))}</span>
          <span><i class="blueprint-dot blueprint-dot--warn"></i>${esc(tr("波动", "Degraded"))}</span>
          <span><i class="blueprint-dot blueprint-dot--bad"></i>${esc(tr("离线", "Offline"))}</span>
        </div>
        ${actionsHtml}
      </div>
    </div>
  `;
}

const activeCanvasAbort = new Map<string, AbortController>();
const activeCanvasPan = new Map<string, { x: number; y: number }>();

export function resetTopologyCanvasPan(scopeKey: string): void {
  activeCanvasPan.delete(scopeKey);
}

export function bindTopologyCanvasInteractions(
  canvasScroll: HTMLElement | null,
  opts: {
    scopeKey?: string;
    selectedNodeId: string | null;
    onSelectNode: (nodeId: string) => void;
    onClearSelection?: () => void;
    onWheelZoom?: (delta: number) => void;
    onEscape?: () => void;
  },
): void {
  if (!canvasScroll) return;

  const scope = opts.scopeKey ?? canvasScroll.id ?? "default";
  activeCanvasAbort.get(scope)?.abort();
  const ac = new AbortController();
  activeCanvasAbort.set(scope, ac);

  const clamp = (val: number, min: number, max: number) => Math.max(min, Math.min(max, val));
  const svgEl = canvasScroll.querySelector<SVGSVGElement>(".topo-svg");
  const applyTransform = (x: number, y: number) => {
    const rx = Math.round(x);
    const ry = Math.round(y);
    activeCanvasPan.set(scope, { x: rx, y: ry });
    if (svgEl) {
      svgEl.style.transform = rx === 0 && ry === 0 ? "" : `translate3d(${rx}px, ${ry}px, 0)`;
    }
  };

  const savedPan = activeCanvasPan.get(scope);
  if (svgEl && savedPan && (savedPan.x !== 0 || savedPan.y !== 0)) {
    applyTransform(savedPan.x, savedPan.y);
  }

  let dragging = false;
  let moved = false;
  let activePointerId = -1;
  let startX = 0;
  let startY = 0;
  let startLeft = 0;
  let startTop = 0;
  let startPanX = 0;
  let startPanY = 0;
  let suppressClick = false;

  canvasScroll.addEventListener(
    "dragstart",
    (e) => {
      e.preventDefault();
    },
    { signal: ac.signal },
  );

  canvasScroll.addEventListener(
    "pointerdown",
    (e) => {
      if (e.button !== 0 || e.pointerType === "touch") return;
      dragging = true;
      moved = false;
      activePointerId = e.pointerId;
      startX = e.clientX;
      startY = e.clientY;
      startLeft = canvasScroll.scrollLeft;
      startTop = canvasScroll.scrollTop;
      const curPan = activeCanvasPan.get(scope) ?? { x: 0, y: 0 };
      startPanX = curPan.x;
      startPanY = curPan.y;
    },
    { signal: ac.signal },
  );

  window.addEventListener(
    "pointermove",
    (e) => {
      if (!dragging || (activePointerId !== -1 && e.pointerId !== activePointerId)) return;
      const dx = e.clientX - startX;
      const dy = e.clientY - startY;
      if (!moved && Math.hypot(dx, dy) > 4) {
        moved = true;
        canvasScroll.classList.add("is-panning");
        try {
          canvasScroll.setPointerCapture(e.pointerId);
        } catch {
          // Ignore environments disallowing pointer capture
        }
        window.getSelection?.()?.removeAllRanges();
      }
      if (moved) {
        const maxScrollX = Math.max(0, canvasScroll.scrollWidth - canvasScroll.clientWidth);
        const maxScrollY = Math.max(0, canvasScroll.scrollHeight - canvasScroll.clientHeight);
        const svgRect = svgEl?.getBoundingClientRect();
        const maxFreeX = Math.max(220, Math.round((svgRect?.width || canvasScroll.clientWidth) * 0.45));
        const maxFreeY = Math.max(180, Math.round((svgRect?.height || canvasScroll.clientHeight) * 0.35));

        const totalOffsetX = startPanX - startLeft + dx;
        const nextLeft = clamp(-totalOffsetX, 0, maxScrollX);
        canvasScroll.scrollLeft = nextLeft;
        const nextPanX = clamp(totalOffsetX + nextLeft, -maxFreeX, maxFreeX);

        const totalOffsetY = startPanY - startTop + dy;
        const nextTop = clamp(-totalOffsetY, 0, maxScrollY);
        canvasScroll.scrollTop = nextTop;
        const nextPanY = clamp(totalOffsetY + nextTop, -maxFreeY, maxFreeY);

        applyTransform(nextPanX, nextPanY);
      }
    },
    { passive: true, signal: ac.signal },
  );

  const endDrag = (e?: PointerEvent) => {
    if (!dragging) return;
    if (e && activePointerId !== -1 && e.pointerId !== activePointerId) return;
    dragging = false;
    activePointerId = -1;
    canvasScroll.classList.remove("is-panning");
    try {
      if (e && canvasScroll.hasPointerCapture(e.pointerId)) {
        canvasScroll.releasePointerCapture(e.pointerId);
      }
    } catch {
      // Ignore
    }
    if (moved) {
      suppressClick = true;
      window.setTimeout(() => {
        suppressClick = false;
      }, 60);
    }
    moved = false;
  };
  window.addEventListener("pointerup", endDrag, { passive: true, signal: ac.signal });
  window.addEventListener("pointercancel", endDrag, { passive: true, signal: ac.signal });

  canvasScroll.addEventListener(
    "dblclick",
    (e) => {
      if ((e.target as Element | null)?.closest("[data-topo-node]")) return;
      canvasScroll.scrollLeft = 0;
      canvasScroll.scrollTop = 0;
      applyTransform(0, 0);
    },
    { signal: ac.signal },
  );

  canvasScroll.addEventListener(
    "click",
    (e) => {
      if (suppressClick) return;
      const target = (e.target as Element | null)?.closest("[data-topo-node]");
      const nodeId = target?.getAttribute("data-topo-node");
      if (nodeId) {
        opts.onSelectNode(nodeId);
      } else if (opts.onClearSelection) {
        opts.onClearSelection();
      }
    },
    { signal: ac.signal },
  );

  canvasScroll.addEventListener(
    "keydown",
    (e) => {
      if (e.key === "Escape" && opts.onEscape) {
        opts.onEscape();
        return;
      }
      if (e.key !== "Enter" && e.key !== " ") return;
      const target = (e.target as Element | null)?.closest("[data-topo-node]");
      const nodeId = target?.getAttribute("data-topo-node");
      if (nodeId) {
        e.preventDefault();
        opts.onSelectNode(nodeId);
      }
    },
    { signal: ac.signal },
  );

  if (opts.onWheelZoom) {
    canvasScroll.addEventListener(
      "wheel",
      (e) => {
        if (!(e.ctrlKey || e.metaKey)) return;
        e.preventDefault();
        opts.onWheelZoom?.(e.deltaY < 0 ? 0.15 : -0.15);
      },
      { passive: false, signal: ac.signal },
    );
  }
}
