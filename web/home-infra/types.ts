import type {
  HealthState,
  HomeInfraSiteDevice,
  HomeInfraSiteSummary,
} from "../../src/types.ts";
import {
  aggregateDeviceGroupState,
  combineWorstState,
  deviceStatusToHealth,
  layoutTreeGraph,
  nodeMetricsFromRecord,
  type TopoColumn,
  type TopoEdge,
  type TopoGraph,
  type TopoInspectorChild,
  type TopoMetric,
  type TopoNode,
  type TopoNodeKind,
  type TopoOrientation,
  type TopoTier,
  type TopoZoom,
  type TreeNodeSpec,
  unifiStatusZh,
} from "../shared/blueprint-topology.ts";

export type {
  TopoColumn,
  TopoEdge,
  TopoGraph,
  TopoInspectorChild,
  TopoMetric,
  TopoNode,
  TopoNodeKind,
  TopoOrientation,
  TopoTier,
  TopoZoom,
  TreeNodeSpec,
};

export {
  aggregateDeviceGroupState,
  combineWorstState,
  deviceStatusToHealth,
  layoutTreeGraph,
  nodeMetricsFromRecord,
  unifiStatusZh,
};

export type InventoryDomainFilter = "all" | "network" | "compute" | "storage" | "power";
export type FleetHostFilter = "all" | "online" | "sleeping" | "gpu" | "infra";
export type TopoLayoutPreference = "auto" | "vertical" | "horizontal";
export type InventoryEntityKind = "host" | "vm" | "lxc" | "physical";
export type UserResourceSortBy = "ai" | "cpu" | "storage";

export interface HomeInfraPageState {
  activeTab: string;
  tabOrder: string[];
  tabReorderMode: boolean;
  selectedNodeId: string | null;
  expandedGroups: Set<string>;
  layoutMode: TopoLayoutPreference;
  inspectorOpen: boolean;
  fullscreen: boolean;
  zoom: TopoZoom;
  domainFilter: InventoryDomainFilter;
  fleetHostFilter?: FleetHostFilter;
  coordHostFilter?: "all" | "idle_gpu" | "attention";
  computeFoldOpen?: boolean;
  userSortBy?: UserResourceSortBy;
  showAllUsers?: boolean;
  showFriendDevices: boolean;
  showTenantAccess?: boolean;
  newTokenPlaintext?: string | null;
  notice: string;
}

export interface HomeInfraRenderCallbacks {
  onStateChange: () => void;
  onTestAlert: (btn: HTMLButtonElement) => Promise<void>;
  onNavigatePrivateView?: (targetView: "fleet" | "home-infra") => void;
  onCreateToken?: (label: string, scopes: string[]) => Promise<void>;
  onRevokeToken?: (tokenId: string) => Promise<void>;
  onLoadDemoSnapshot?: () => Promise<void>;
  onClearDemoSnapshot?: () => Promise<void>;
  onSaveCloudTargets?: (siteName: string, targetsText: string) => Promise<void>;
  onOpenCreateSharedSpace?: () => void;
  onSaveSharedSpaceSettings?: (patch: {
    name: string;
    description: string;
    visibilityMode: string;
    viewerDomains: string;
    hideIpForViewers: boolean;
  }) => Promise<void>;
  onAddSharedSpaceMembers?: (emailsText: string, role: "viewer" | "admin") => Promise<void>;
  onRemoveSharedSpaceMember?: (email: string) => Promise<void>;
  onRemoveCollectorHost?: (collectorHost: string) => Promise<void>;
  onDeleteSharedSpace?: () => Promise<void>;
}

export interface InventoryRow {
  assetId?: string;
  name: string;
  modelOrRole: string;
  domain: "network" | "compute" | "storage" | "power";
  domains?: Array<"network" | "compute" | "storage" | "power">;
  domainLabel: string;
  entityKind: InventoryEntityKind;
  parentAssetId?: string;
  guestTag?: string;
  childCount?: number;
  siteLabel: string;
  ip: string;
  state: HealthState;
  powerState?: "online" | "sleeping" | "offline";
  statusText: string;
  summary: string;
  targetTab: string;
  targetNodeId: string;
  managedFriend: boolean;
}

export type HomeInfraTypesKeep = HomeInfraSiteDevice | HomeInfraSiteSummary;
