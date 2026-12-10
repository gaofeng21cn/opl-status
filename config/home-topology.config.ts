import type { HealthState, HomeInfraSiteDevice, PrivateTopologyOverride } from "../src/types.ts";

/**
 * Synthetic RFC 5737 starter configuration for the optional Private Multi-Site Network Topology (`/home-infra`).
 * In multi-tenant deployments, each tenant's collector or encrypted vault entry (`home_infra:topology`)
 * supplies its own `PrivateTopologyOverride` merged dynamically at render time via `resolveEffectiveTopology()`,
 * so zero private IPs, room numbers, or site names ever reside in the shared repository.
 */
export const GATEWAY_SHORTNAMES = new Set(["UDMEA4C", "UDMPROSE", "UDR", "UDRULT"]);
export const HOME_SWITCH_SHORTNAMES = new Set(["US624P", "US68P"]);
export const HOME_MULTI_SITE_CORE_SHORTNAMES = new Set(["US624P", "US68P", "UPS26", "USPRPS"]);
export const HOME_DEDUP_LOCAL_SHORTNAMES = new Set(["UDMEA4C", "UPS26", "USPRPS"]);

export interface NocDeviceMeta {
  assetId: string;
  displayName: string;
  model: string;
  ip?: string;
  roleBadge: string;
  edgeLabel?: string;
  uplinkLabel: string;
  summary: string;
}

export const HOME_TOPOLOGY_CONFIG = {
  wan: {
    id: "home-wan",
    assetId: "site-ont-01",
    label: "Fiber ONT Boundary",
    defaultSublabel: "XG-PON ONT · 192.0.2.1",
    ip: "192.0.2.1",
    model: "XG-PON Optical Terminal",
    uplinkLabel: "2.5GbE Primary WAN + IPv6 PD /64",
    roleBadge: "ACCESS · ONT",
    summary: "Primary fiber WAN boundary with 2.5GbE primary uplink and 1GbE failover uplink.",
    wan2EdgeLabel: "WAN2 1G Failover",
  },
  r76s1: {
    id: "r76s-1",
    assetId: "site-hv-01",
    defaultName: "Edge Hypervisor #1",
    defaultIp: "192.0.2.10",
    defaultModel: "Mini-PC · Proxmox VE",
    edgeLabel: "2.5G Trunk",
    uplinkLabel: "ONT 2.5GbE → eth0(wan)",
    roleBadge: "COMPUTE · PVE",
    defaultSummary: "Edge hypervisor hosting virtualized routing and weekly NAS snapshots.",
  },
  router: {
    id: "home-br-01",
    assetId: "site-br-01",
    defaultName: "OpenWrt Border Router",
    defaultIp: "192.0.2.2",
    defaultModel: "OpenWrt VM",
    edgeLabel: "Policy Routing",
    uplinkLabel: "PVE #1 → Core Gateway WAN1",
    roleBadge: "EDGE · ROUTER",
    defaultSummary: "Transparent policy router and encrypted mesh tunnel endpoint.",
  },
  gateway: {
    id: "home-gateway",
    assetId: "site-gw-01",
    defaultName: "Core Security Gateway",
    defaultIp: "192.0.2.3",
    defaultModel: "UniFi Dream Machine",
    edgeLabel: "WAN1 · 2.5G",
    defaultUplinkLabel: "WAN1 Primary + WAN2 Failover",
    roleBadge: "CORE · GATEWAY",
    defaultSummary: "Core L3 VLAN gateway, IDS/IPS firewall, and dual-WAN failover controller.",
  },
  swPoe: {
    id: "sw-poe",
    assetId: "site-sw-01",
    defaultName: "Core 24-Port PoE Switch",
    defaultIp: "192.0.2.11",
    defaultModel: "USW Ent 24 PoE",
    fullModel: "Enterprise 24 PoE Switch",
    edgeLabel: "20G LACP",
    uplinkLabel: "site-gw-01 (20GbE LACP)",
    roleBadge: "DIST · SWITCH",
    summary: "Primary aggregation PoE switch for wired access points and rack power units.",
  },
  swLiyixue: {
    id: "sw-zone-b",
    assetId: "site-sw-02",
    defaultName: "Zone-B 8-Port PoE Switch",
    defaultIp: "192.0.2.12",
    defaultModel: "USW Ent 8 PoE",
    fullModel: "Enterprise 8 PoE Switch",
    edgeLabel: "10G SFP+",
    uplinkLabel: "site-gw-01 (10GbE SFP+)",
    roleBadge: "DIST · SWITCH",
    summary: "Secondary VLAN aggregation switch for isolated room access points.",
  },
  apCeiling: {
    id: "ap-main-ceiling",
    assetId: "site-ap-main-01",
    defaultName: "Main Ceiling Wi-Fi 7 AP",
    defaultIp: "192.0.2.21",
    defaultModel: "U7 Pro",
    edgeLabel: "10G PoE",
    uplinkLabel: "site-gw-01 (10GbE)",
    roleBadge: "ACCESS · WI-FI 7",
    summary: "Primary tri-band Wi-Fi 7 ceiling access point and mesh root.",
  },
  unas: {
    id: "nas-lake-01",
    assetId: "site-nas-01",
    defaultName: "Cold Backup NAS",
    defaultIp: "192.0.2.31",
    defaultModel: "4-Bay NAS",
    edgeLabel: "10G SFP+",
    uplinkLabel: "site-gw-01 (10GbE) · NFS Backup Target",
    roleBadge: "STORAGE · LAKE",
    defaultSummary: "Bulk storage array hosting automated hypervisor and workstation backups.",
  },
  rs422: {
    id: "nas-flash-01",
    assetId: "site-nas-02",
    defaultName: "All-Flash Hot NAS",
    defaultIp: "192.0.2.32",
    defaultModel: "4-Bay Flash NAS",
    edgeLabel: "10G SFP+",
    uplinkLabel: "site-gw-01 (10GbE)",
    roleBadge: "STORAGE · FLASH",
    defaultSummary: "Low-latency NVMe/SSD storage node for active workspaces and subnet routing.",
  },
  r76s2: {
    id: "r76s-2",
    assetId: "site-hv-02",
    defaultName: "Services Hypervisor #2",
    defaultIp: "192.0.2.13",
    defaultModel: "Mini-PC · Proxmox VE",
    edgeLabel: "1G LAN",
    uplinkLabel: "Core VLAN 1 (1GbE)",
    roleBadge: "COMPUTE · PVE",
    defaultSummary: "Secondary hypervisor running automation workloads and the 5-minute telemetry agent.",
  },
  haos: {
    id: "haos",
    assetId: "site-svc-haos",
    defaultName: "Home Automation VM",
    defaultModel: "VM 101",
    edgeLabel: "VM 101",
    uplinkLabel: "site-hv-02 vmbr0",
    roleBadge: "APP · AUTOMATION",
    defaultSummary: "Local automation & Matter controller VM with daily NAS snapshots.",
  },
  scrypted: {
    id: "scrypted",
    assetId: "site-svc-video",
    defaultName: "Video Bridge LXC",
    defaultModel: "LXC 102",
    edgeLabel: "LXC 102",
    uplinkLabel: "site-hv-02 vmbr0",
    roleBadge: "APP · VIDEO",
    defaultSummary: "Lightweight stream bridge container.",
  },
  ups: {
    id: "power-ups",
    assetId: "site-pwr-ups01",
    defaultName: "Rack UPS 2U",
    defaultIp: "192.0.2.41",
    defaultModel: "Rack UPS 2U",
    edgeLabel: "100M",
    uplinkLabel: "site-sw-01",
    roleBadge: "POWER · UPS",
    defaultSummary: "Rack battery backup and AC power telemetry unit.",
  },
  rps: {
    id: "power-rps",
    assetId: "site-pwr-rps01",
    defaultName: "Redundant DC Power",
    defaultIp: "192.0.2.42",
    defaultModel: "USP-RPS",
    edgeLabel: "1G",
    uplinkLabel: "site-sw-01",
    roleBadge: "POWER · RPS",
    defaultSummary: "Redundant DC power failover unit for core gateway and switches.",
  },
  apGroups: {
    wired2703: {
      id: "ap-group-zone-a",
      assetId: "site-apgrp-a",
      label: "Zone-A Wired AP Cluster",
      edgeLabel: "2.5G PoE",
      modelHint: "Wi-Fi 6E × 4",
      uplinkLabel: "site-sw-01 PoE",
      roleBadge: "ACCESS · AP CLUSTER",
      summary: "Zone-A wired access points; expand to inspect individual devices.",
      extraMetric: { label: "Channel Plan", value: "80MHz Non-overlapping" },
    },
    wired2603: {
      id: "ap-group-zone-b",
      assetId: "site-apgrp-b",
      label: "Zone-B Wired AP Cluster",
      edgeLabel: "1G PoE",
      modelHint: "In-Wall AP × 4",
      uplinkLabel: "site-sw-02 PoE",
      roleBadge: "ACCESS · VLAN 2 CLUSTER",
      summary: "Zone-B isolated VLAN wired access points.",
      extraMetric: { label: "VLAN", value: "VLAN 2" },
    },
  },
  meshGuest: {
    id: "ap-mesh-hop1",
    assetId: "site-ap-mesh-01",
    displayName: "Mesh Relay Hop 1",
    edgeLabel: "Mesh Hop 1",
    uplinkLabel: "5GHz Mesh ← site-ap-main-01",
    roleBadge: "ACCESS · MESH 1",
    summary: "First-hop wireless mesh relay access point.",
  },
  meshLiving: {
    id: "ap-mesh-hop2",
    assetId: "site-ap-mesh-02",
    displayName: "Mesh Relay Hop 2",
    edgeLabel: "Mesh Hop 2",
    uplinkLabel: "5GHz Mesh ← site-ap-mesh-01",
    roleBadge: "ACCESS · MESH 2",
    summary: "Second-hop wireless mesh access point.",
  },
  camera: {
    id: "cam-01",
    assetId: "site-cam-01",
    displayName: "Indoor Protect Camera",
    edgeLabel: "Protect",
    uplinkLabel: "Wi-Fi · Local NVR",
    roleBadge: "SECURITY · CAM",
    summary: "Local NVR security camera.",
  },
};

export type HomeTopologyConfigShape = typeof HOME_TOPOLOGY_CONFIG;

export const HOME_AP_REGISTRY: Record<
  string,
  { assetId: string; displayName: string; roleBadge: string; uplinkLabel: string; summary: string }
> = {};

export const LAB_TOPOLOGY_CONFIG = {
  cpe: {
    assetId: "office-cpe-01",
    displayName: "Office 5G Modem",
    model: "5G CPE",
    ip: "198.51.100.1",
    roleBadge: "ACCESS · 5G CPE",
    uplinkLabel: "Cellular 5G Uplink",
    wan2EdgeLabel: "WAN2 Failover",
    summary: "Office cellular WAN boundary with failover uplink.",
  },
  router: {
    assetId: "office-br-01",
    displayName: "Office Policy Router",
    model: "OpenWrt Router",
    ip: "198.51.100.2",
    edgeLabel: "OpenWrt",
    toGatewayEdgeLabel: "WAN1 · 1G",
    roleBadge: "EDGE · ROUTER",
    uplinkLabel: "5G CPE → OpenWrt + Mesh VPN",
    summary: "Office policy router and site-to-site VPN node.",
  },
  gateway: {
    assetId: "office-gw-01",
    displayName: "Office Core Gateway",
    model: "UniFi UDM SE",
    roleBadge: "CORE · GATEWAY",
    summary: "Office multi-VLAN security gateway and dual-WAN controller.",
  },
  u6Pro: {
    assetId: "office-ap-01",
    displayName: "Office Main AP",
    edgeLabelMulti: "1G PoE",
    edgeLabelSingle: "P1 1G PoE",
    uplinkLabel: "office-gw-01 P1",
    roleBadgeMulti: "ACCESS · MESH ROOT",
    roleBadgeSingle: "ACCESS · WI-FI AP",
    summaryMulti: "Primary office access point.",
    summarySingle: "Primary office access point.",
  },
  u6Mesh: {
    assetId: "office-ap-02",
    displayName: "Office Mesh AP",
    edgeLabel: "5G Mesh",
    uplinkLabel: "5GHz Mesh ← office-ap-01",
    roleBadgeMulti: "ACCESS · MESH",
    roleBadgeSingle: "ACCESS · MESH",
    summaryMulti: "Wireless mesh extension AP.",
    summarySingle: "Wireless mesh extension AP.",
  },
  nas: {
    assetId: "office-nas-01",
    displayName: "Office NAS",
    model: "6-Bay NAS",
    ip: "198.51.100.10",
    edgeLabel: "10G SFP+",
    uplinkLabel: "office-gw-01 SFP+",
    roleBadge: "STORAGE · NAS",
    summary: "Office local storage and backup node.",
  },
};

export const HOSPITAL_TOPOLOGY_CONFIG = {
  router: {
    assetId: "branch-br-01",
    displayName: "Branch Edge Router",
    model: "OpenWrt Appliance",
    ip: "203.0.113.1",
    edgeLabel: "WAN",
    roleBadge: "EDGE · ROUTER",
    summary: "Branch policy router and encrypted tunnel client.",
  },
  gateway: {
    assetId: "branch-gw-01",
    displayName: "Branch All-in-One Gateway",
    model: "UniFi Dream Router",
    roleBadge: "CORE · GATEWAY",
    summary: "Branch integrated gateway and Wi-Fi 6 controller.",
  },
  wifi: {
    assetId: "branch-wifi-01",
    displayName: "Branch Wi-Fi / LAN",
    model: "Integrated Wi-Fi 6",
    edgeLabel: "Integrated",
    roleBadge: "ACCESS · INTEGRATED",
    summary: "Integrated dual-band Wi-Fi 6 and wired LAN.",
  },
  glkvm: {
    assetId: "branch-kvm-01",
    displayName: "Branch IP-KVM Terminal",
    model: "IP-KVM Appliance",
    edgeLabel: "LAN P3",
    uplinkLabel: "branch-gw-01 P3 · Encrypted Relay",
    roleBadge: "OPS · KVM",
    summary: "Out-of-band remote maintenance terminal.",
  },
};

export const XIONGGE_TOPOLOGY_CONFIG = {
  gateway: {
    assetId: "partner-gw-01",
    displayName: "Partner Site Gateway",
    roleBadge: "EXT · UNIFI",
    summary: "External federated observation gateway (excluded from primary SLA alerts).",
  },
  apP2: {
    assetId: "partner-ap-01",
    displayName: "Partner AP #1",
    edgeLabel: "P2 Wired",
    roleBadge: "EXT · AP P2",
    summary: "Wired dual-band access point on Port 2.",
  },
  apP3: {
    assetId: "partner-ap-02",
    displayName: "Partner AP #2",
    edgeLabel: "P3 Wired",
    roleBadge: "EXT · AP P3",
    summary: "Wired dual-band access point on Port 3.",
  },
};

export type HomeDeviceRole =
  | "gateway"
  | "sw-poe"
  | "sw-liyixue"
  | "ap-ceiling"
  | "ups"
  | "rps"
  | "mesh-guest"
  | "mesh-living"
  | "camera"
  | "ap-2703"
  | "ap-2603"
  | "other";

export interface ResolvedTenantTopology {
  hasCustomHomeBlueprint: boolean;
  home: HomeTopologyConfigShape;
  apRegistry: typeof HOME_AP_REGISTRY;
  lab: typeof LAB_TOPOLOGY_CONFIG;
  hospital: typeof HOSPITAL_TOPOLOGY_CONFIG;
  partner: typeof XIONGGE_TOPOLOGY_CONFIG;
  apGroupPrefixes: { wiredA: string; wiredB: string };
  resolveSiteDisplayName: (siteName: string) => string;
  matchHomeDeviceRole: (dev: HomeInfraSiteDevice) => HomeDeviceRole;
  resolveHomeApRegistry: (dev: HomeInfraSiteDevice) => {
    assetId: string;
    displayName: string;
    roleBadge: string;
    uplinkLabel: string;
    summary: string;
  };
  resolveSiteDeviceCanonicalMeta: (
    siteName: string,
    dev: HomeInfraSiteDevice,
    isGw: boolean,
  ) => { assetId: string; displayName: string; roleBadge: string; uplinkLabel?: string; summary?: string };
}

function deepMergeRecord<T extends Record<string, unknown>>(base: T, patch?: Record<string, unknown>): T {
  if (!patch || typeof patch !== "object") return base;
  const out: Record<string, unknown> = { ...base };
  for (const [k, v] of Object.entries(patch)) {
    if (v === undefined) continue;
    const prev = out[k];
    if (
      prev &&
      typeof prev === "object" &&
      !Array.isArray(prev) &&
      v &&
      typeof v === "object" &&
      !Array.isArray(v)
    ) {
      out[k] = deepMergeRecord(prev as Record<string, unknown>, v as Record<string, unknown>);
    } else {
      out[k] = v;
    }
  }
  return out as T;
}

export function resolveEffectiveTopology(override?: PrivateTopologyOverride): ResolvedTenantTopology {
  const home = deepMergeRecord(HOME_TOPOLOGY_CONFIG, override?.home);
  const apRegistry = { ...HOME_AP_REGISTRY, ...(override?.apRegistry ?? {}) };
  const lab = deepMergeRecord(LAB_TOPOLOGY_CONFIG, override?.lab);
  const hospital = deepMergeRecord(HOSPITAL_TOPOLOGY_CONFIG, override?.hospital);
  const partner = deepMergeRecord(XIONGGE_TOPOLOGY_CONFIG, override?.partner);
  const apGroupPrefixes = {
    wiredA: override?.apGroupPrefixes?.wiredA || "ZoneA-",
    wiredB: override?.apGroupPrefixes?.wiredB || "ZoneB-",
  };
  const customSiteNames = override?.siteDisplayNames ?? {};
  const roleRules = override?.roleRules ?? [];

  const siteDisplayFn = (siteName: string): string => {
    const lower = siteName.toLowerCase();
    for (const [matchKey, label] of Object.entries(customSiteNames)) {
      if (lower === matchKey.toLowerCase() || lower.includes(matchKey.toLowerCase())) {
        return label;
      }
    }
    if (lower.includes("partner") || lower.includes("ext")) return "Partner Site";
    if (lower.includes("home")) return "Primary Home Site";
    if (lower.includes("lab") || lower.includes("office")) return "Office Lab";
    if (lower.includes("branch") || lower.includes("hospital")) return "Branch Site";
    return siteName;
  };

  const matchRoleFn = (dev: HomeInfraSiteDevice): HomeDeviceRole => {
    const sn = dev.shortname.toUpperCase();
    for (const rule of roleRules) {
      if (rule.shortname && sn !== rule.shortname.toUpperCase()) continue;
      if (rule.nameIncludes && !dev.name.includes(rule.nameIncludes)) continue;
      if (rule.nameStartsWith && !dev.name.startsWith(rule.nameStartsWith)) continue;
      if (rule.productLine && dev.productLine !== rule.productLine) continue;
      return rule.role;
    }
    if (sn === "UDMEA4C") return "gateway";
    if (sn === "US624P") return "sw-poe";
    if (sn === "US68P") return "sw-liyixue";
    if (sn === "U7PROXGS") return "ap-ceiling";
    if (sn === "UPS26" || dev.name.includes("UPS")) return "ups";
    if (sn === "USPRPS" || dev.name.includes("RPS")) return "rps";
    if (dev.productLine === "protect" || sn.includes("UVC")) return "camera";
    if (apGroupPrefixes.wiredA && dev.name.startsWith(apGroupPrefixes.wiredA)) return "ap-2703";
    if (apGroupPrefixes.wiredB && dev.name.startsWith(apGroupPrefixes.wiredB)) return "ap-2603";
    return "other";
  };

  const resolveApFn = (dev: HomeInfraSiteDevice) => {
    const exact = apRegistry[dev.name];
    if (exact) return exact;
    return {
      assetId: `site-ap-${dev.name.toLowerCase().replace(/[^a-z0-9]+/g, "-")}`,
      displayName: dev.name,
      roleBadge: "ACCESS · WI-FI AP",
      uplinkLabel: "Core LAN",
      summary: `${dev.model} access point.`,
    };
  };

  const resolveSiteDevMetaFn = (
    siteName: string,
    dev: HomeInfraSiteDevice,
    isGw: boolean,
  ): { assetId: string; displayName: string; roleBadge: string; uplinkLabel?: string; summary?: string } => {
    const lower = siteName.toLowerCase();
    const isPartner = lower.includes("partner") || lower.includes("ext") || lower.includes("friend");
    if (lower.includes("home") && !isPartner && !(customSiteNames && Object.keys(customSiteNames).some((k) => k.toLowerCase() !== "home" && lower.includes(k.toLowerCase()) && !k.toLowerCase().includes("home")))) {
      switch (matchRoleFn(dev)) {
        case "gateway":
          return {
            assetId: home.gateway.assetId,
            displayName: home.gateway.defaultName,
            roleBadge: home.gateway.roleBadge,
          };
        case "sw-poe":
          return {
            assetId: home.swPoe.assetId,
            displayName: home.swPoe.defaultName,
            roleBadge: home.swPoe.roleBadge,
            uplinkLabel: home.swPoe.uplinkLabel,
            summary: home.swPoe.summary,
          };
        case "sw-liyixue":
          return {
            assetId: home.swLiyixue.assetId,
            displayName: home.swLiyixue.defaultName,
            roleBadge: home.swLiyixue.roleBadge,
            uplinkLabel: home.swLiyixue.uplinkLabel,
            summary: home.swLiyixue.summary,
          };
        case "ups":
          return {
            assetId: home.ups.assetId,
            displayName: home.ups.defaultName,
            roleBadge: home.ups.roleBadge,
            uplinkLabel: home.ups.uplinkLabel,
            summary: home.ups.defaultSummary,
          };
        case "rps":
          return {
            assetId: home.rps.assetId,
            displayName: home.rps.defaultName,
            roleBadge: home.rps.roleBadge,
            uplinkLabel: home.rps.uplinkLabel,
            summary: home.rps.defaultSummary,
          };
        case "camera":
          return {
            assetId: home.camera.assetId,
            displayName: home.camera.displayName,
            roleBadge: home.camera.roleBadge,
            uplinkLabel: home.camera.uplinkLabel,
            summary: home.camera.summary,
          };
        default:
          return resolveApFn(dev);
      }
    }
    if (lower.includes("lab") || lower.includes("office")) {
      if (isGw) {
        return {
          assetId: lab.gateway.assetId,
          displayName: lab.gateway.displayName,
          roleBadge: lab.gateway.roleBadge,
          summary: lab.gateway.summary,
        };
      }
      if (dev.name.includes("Pro")) {
        return {
          assetId: lab.u6Pro.assetId,
          displayName: lab.u6Pro.displayName,
          roleBadge: lab.u6Pro.roleBadgeSingle,
          uplinkLabel: lab.u6Pro.uplinkLabel,
          summary: lab.u6Pro.summarySingle,
        };
      }
      if (dev.name.includes("Mesh")) {
        return {
          assetId: lab.u6Mesh.assetId,
          displayName: lab.u6Mesh.displayName,
          roleBadge: lab.u6Mesh.roleBadgeSingle,
          uplinkLabel: lab.u6Mesh.uplinkLabel,
          summary: lab.u6Mesh.summarySingle,
        };
      }
    }
    if (lower.includes("hospital") || lower.includes("branch")) {
      if (isGw) {
        return {
          assetId: hospital.gateway.assetId,
          displayName: hospital.gateway.displayName,
          roleBadge: hospital.gateway.roleBadge,
          summary: hospital.gateway.summary,
        };
      }
    }
    if (isGw && override?.partner && lower.includes("partner")) {
      return {
        assetId: partner.gateway.assetId,
        displayName: partner.gateway.displayName,
        roleBadge: partner.gateway.roleBadge,
        summary: partner.gateway.summary,
      };
    }
    const exact = apRegistry[dev.name];
    if (exact) return exact;
    return {
      assetId: `${siteName.toLowerCase().replace(/[^a-z0-9]+/g, "-")}-${dev.shortname.toLowerCase()}`,
      displayName: dev.name,
      roleBadge: isGw ? "CORE · GATEWAY" : "ACCESS · DEVICE",
    };
  };

  return {
    hasCustomHomeBlueprint: Boolean(override?.home),
    home,
    apRegistry,
    lab,
    hospital,
    partner,
    apGroupPrefixes,
    resolveSiteDisplayName: siteDisplayFn,
    matchHomeDeviceRole: matchRoleFn,
    resolveHomeApRegistry: resolveApFn,
    resolveSiteDeviceCanonicalMeta: resolveSiteDevMetaFn,
  };
}

const DEFAULT_RESOLVED = resolveEffectiveTopology();

export function resolveSiteDisplayName(siteName: string, override?: PrivateTopologyOverride): string {
  return (override ? resolveEffectiveTopology(override) : DEFAULT_RESOLVED).resolveSiteDisplayName(siteName);
}

export function matchHomeDeviceRole(dev: HomeInfraSiteDevice, override?: PrivateTopologyOverride): HomeDeviceRole {
  return (override ? resolveEffectiveTopology(override) : DEFAULT_RESOLVED).matchHomeDeviceRole(dev);
}

export function resolveHomeApRegistry(dev: HomeInfraSiteDevice, override?: PrivateTopologyOverride) {
  return (override ? resolveEffectiveTopology(override) : DEFAULT_RESOLVED).resolveHomeApRegistry(dev);
}

export function resolveSiteDeviceCanonicalMeta(
  siteName: string,
  dev: HomeInfraSiteDevice,
  isGw: boolean,
  override?: PrivateTopologyOverride,
) {
  return (override ? resolveEffectiveTopology(override) : DEFAULT_RESOLVED).resolveSiteDeviceCanonicalMeta(
    siteName,
    dev,
    isGw,
  );
}

export function buildHomeStatusMapKey(id: string): HealthState | undefined {
  void id;
  return undefined;
}
