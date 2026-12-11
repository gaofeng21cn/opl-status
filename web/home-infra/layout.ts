import type { HomeInfraSiteDevice, HomeInfraSiteSummary } from "../../src/types.ts";
import {
  aggregateDeviceGroupState,
  combineWorstState,
  deviceStatusToHealth,
  estimateSvgTextWidth,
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
  truncateSvgText,
  unifiStatusZh,
} from "../shared/blueprint-topology.ts";
import { tr } from "../shared/i18n.ts";
import { GATEWAY_SHORTNAMES } from "./topology-config.ts";

export {
  aggregateDeviceGroupState,
  combineWorstState,
  deviceStatusToHealth,
  estimateSvgTextWidth,
  layoutTreeGraph,
  layoutVerticalBlueprint,
  nodeMetricsFromRecord,
  truncateSvgText,
  unifiStatusZh,
};
export type {
  TopoColumn,
  TopoEdge,
  TopoGraph,
  TopoMetric,
  TopoNode,
  TopoOrientation,
  TreeNodeSpec,
  VerticalBlueprintSpec,
  VerticalChildBranch,
  VerticalColumnSpec,
};

export function findUniFiDevice(
  devices: HomeInfraSiteDevice[],
  matcher: (d: HomeInfraSiteDevice) => boolean,
): HomeInfraSiteDevice | undefined {
  return devices.find(matcher);
}

export function isGatewayDevice(site: HomeInfraSiteSummary, d: HomeInfraSiteDevice): boolean {
  const sn = d.shortname.toUpperCase();
  const sModel = site.model.toUpperCase();
  return sn === sModel || GATEWAY_SHORTNAMES.has(sn) || d.name.toLowerCase() === site.name.toLowerCase();
}

export function buildDeviceNodeMetrics(d: HomeInfraSiteDevice): TopoMetric[] {
  const out: TopoMetric[] = [
    { label: tr("UniFi 状态", "UniFi Status"), value: d.status === "online" ? tr("在线", "Online") : unifiStatusZh(d.status) },
  ];
  if (d.productLine) out.push({ label: tr("产品线", "Product Line"), value: d.productLine });
  if (d.version) out.push({ label: tr("固件版本", "Firmware"), value: `v${d.version}` });
  return out;
}
