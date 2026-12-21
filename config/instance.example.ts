import type { BillingBaselineItem, MonitoredHostSpec, RegionMeta, ServiceDefinition } from "../src/types.ts";

/**
 * Starter template for deploying your own Status & Ops platform.
 * Copy to `config/instance.config.ts` and replace regions/services with your endpoints.
 */
export const REGIONS: readonly RegionMeta[] = [
  {
    id: "core",
    priority: 1,
    name: "Core Production (US-West)",
    publicName: "Core Services",
    tierLabel: "P0 Core",
    publicTierLabel: "Core",
    roleBadge: "Primary Production",
    subtitle: "API Gateway, Identity & Primary Application Cluster",
    publicSubtitle: "Authentication, Core API, and Web Application",
    badgeTone: "ok",
    sections: [{ group: "core-apps", layout: "service-list", compactRows: false }],
  },
  {
    id: "edge",
    priority: 2,
    name: "Global Edge & Docs",
    publicName: "Web & Docs",
    tierLabel: "P1 Edge",
    publicTierLabel: "Edge",
    roleBadge: "Global CDN",
    subtitle: "Cloudflare Edge Portal & Documentation",
    publicSubtitle: "Public Website and Documentation",
    badgeTone: "neutral",
    sections: [{ group: "edge-sites", layout: "compact-toggle-list" }],
  },
];

export const SERVICES: readonly ServiceDefinition[] = [
  {
    id: "core-api",
    name: "Acme Core API",
    publicName: "Core API",
    region: "core",
    tier: "p0",
    group: "core-apps",
    visibility: "public",
    kind: "http",
    endpoint: "api.example.com",
    url: "https://api.example.com/healthz",
    expectedStatuses: [200],
    description: "Primary REST & GraphQL API cluster",
    publicDescription: "Primary REST & GraphQL API",
  },
  {
    id: "web-app",
    name: "Acme Console",
    publicName: "Web Console",
    region: "core",
    tier: "p0",
    group: "core-apps",
    visibility: "public",
    kind: "http",
    endpoint: "app.example.com",
    url: "https://app.example.com/",
    expectedStatuses: [200],
    description: "Customer dashboard and OIDC login portal",
    publicDescription: "Customer web dashboard",
  },
  {
    id: "docs-portal",
    name: "Acme Documentation",
    publicName: "Developer Docs",
    region: "edge",
    tier: "p1",
    group: "edge-sites",
    visibility: "public",
    kind: "http",
    endpoint: "docs.example.com",
    url: "https://docs.example.com/",
    expectedStatuses: [200],
    description: "Static developer documentation hosted at the edge",
    publicDescription: "Developer documentation site",
  },
];

export const PUBLIC_SERVICES = SERVICES.filter((s) => s.visibility === "public");
export const SERVICE_MAP = new Map(SERVICES.map((s) => [s.id, s]));
export const BILLING_BASELINE: readonly BillingBaselineItem[] = [];
export const MONITORED_HOSTS: readonly MonitoredHostSpec[] = [];
export const HOST_MAP = new Map(MONITORED_HOSTS.map((h) => [h.id, h]));

export const TENCENT_STATIC_BASELINE = {
  snapshotDate: "2026-01-01",
  balanceCny: 0,
  month: "2026-01",
  monthSpendCny: 0,
  monthlyBudgetCny: 1000,
  note: "Optional cloud billing baseline.",
  noteEn: "Optional cloud billing baseline.",
};

export function normalizeConfiguredHostId(rawHostId: string): string {
  for (const h of MONITORED_HOSTS) {
    if (h.id === rawHostId || h.legacyAliases?.includes(rawHostId)) return h.id;
  }
  return rawHostId;
}

export function computeConfiguredFixedMonthlyCny(
  items: readonly BillingBaselineItem[] = BILLING_BASELINE,
): number {
  return items
    .filter((i) => i.statusTag !== "refunded_recycling" && i.monthlyCnyEstimate > 0)
    .reduce((acc, i) => acc + i.monthlyCnyEstimate, 0);
}

export const INSTANCE_CONFIG = {
  brand: {
    parentName: "Acme Lab",
    productName: "Status",
    siteTitle: "Status · Acme Lab",
    adminDashboardTitle: "Operations · Status · Acme Lab",
    homeInfraTitle: "Private Topology · Status · Acme Lab",
    alertsTitle: "Alerts · Status · Acme Lab",
    authProviderName: "OIDC SSO",
    enableOplSwitcher: false,
    defaultAlertFromAddress: "alerts@example.com",
    defaultAlertFromName: "Acme Status Alerts",
    siteTitleEn: "",
    adminDashboardTitleEn: "",
    homeInfraTitleEn: "",
    alertsTitleEn: "",
    probeUserAgentPrefix: "status-probe/1.0",
    footerEngine: {
      publicText: "Automated availability probes every 5 minutes",
      publicTextEn: "Automated availability probes every 5 minutes",
      adminText: "High-availability monitoring engine · 5-minute probe interval",
      adminTextEn: "High-availability monitoring engine · 5-minute probe interval",
    },
    matrixTitles: {
      publicText: "Service Availability & Uptime History",
      publicTextEn: "Service Availability & Uptime History",
      adminText: "Infrastructure & Host Status Matrix",
      adminTextEn: "Infrastructure & Host Status Matrix",
      vantageText: "",
      vantageTextEn: "",
    },
    headlines: {
      operational: {
        publicTitle: "All Systems Operational",
        publicTitleEn: "All Systems Operational",
        publicSub: "Core APIs and web services are responding normally",
        publicSubEn: "Core APIs and web services are responding normally",
        adminTitle: "All Core & Edge Services Operational",
        adminTitleEn: "All Core & Edge Services Operational",
        adminSub: "All monitored endpoints and hosts are healthy",
        adminSubEn: "All monitored endpoints and hosts are healthy",
      },
      degradedAuxOnly: {
        publicTitleTemplate: "Core Systems Operational · {count} Auxiliary Service Degraded",
        publicTitleTemplateEn: "Core Systems Operational · {count} Auxiliary Service Degraded",
        publicSub: "Core APIs remain healthy; affected auxiliary endpoints are highlighted below",
        publicSubEn: "Core APIs remain healthy; affected auxiliary endpoints are highlighted below",
        adminTitleTemplate: "P0 Core Healthy · {count} Auxiliary Endpoint Degraded",
        adminTitleTemplateEn: "P0 Core Healthy · {count} Auxiliary Endpoint Degraded",
        adminSub: "Primary production is stable; check highlighted non-P0 services below",
        adminSubEn: "Primary production is stable; check highlighted non-P0 services below",
      },
      degradedGeneral: {
        title: "Partial Performance Degradation",
        titleEn: "Partial Performance Degradation",
        publicSub: "Review active incidents and highlighted services below",
        publicSubEn: "Review active incidents and highlighted services below",
        adminSub: "Inspect pinned incidents and regional latency metrics below",
        adminSubEn: "Inspect pinned incidents and regional latency metrics below",
      },
      outage: {
        publicTitle: "Core Service Disruption Detected",
        publicTitleEn: "Core Service Disruption Detected",
        publicSub: "Active incident details are pinned below while recovery probes continue",
        publicSubEn: "Active incident details are pinned below while recovery probes continue",
        adminTitle: "P0 Core Service Outage Detected",
        adminTitleEn: "P0 Core Service Outage Detected",
        adminSub: "Active incident domains are pinned below for immediate triage",
        adminSubEn: "Active incident domains are pinned below for immediate triage",
      },
      initializing: {
        title: "Initializing Status Probes",
        titleEn: "Initializing Status Probes",
        sub: "Availability bars will populate after the first 5-minute probe cycle",
        subEn: "Availability bars will populate after the first 5-minute probe cycle",
      },
    },
  },
  regions: REGIONS,
  services: SERVICES,
  publicServices: PUBLIC_SERVICES,
  hosts: MONITORED_HOSTS,
  gcpSummaryStrip: {
    region: "gcp" as const,
    hostSnapshotId: "gcp-summary",
    runnerSnapshotId: "github-runners",
    title: "Cloud Project Summary",
    titleEn: "Cloud Project Summary",
    defaultSpecTag: "default",
    engineLabel: "Primary Engine",
    engineLabelEn: "Primary Engine",
    engineValue: "Cloud Run",
    engineValueEn: "Cloud Run",
    backupLabel: "Offsite Backups",
    backupLabelEn: "Offsite Backups",
    spotLabel: "CI Compute",
    spotLabelEn: "CI Compute",
    runnerLabel: "CI Runners",
    runnerLabelEn: "CI Runners",
  },
  billing: {
    baselineItems: BILLING_BASELINE,
    tencentStaticBaseline: TENCENT_STATIC_BASELINE,
    gcpGrant: {
      monthlyGrantUsd: 0,
      grantValidUntil: "2099-12-31",
      defaultSpotSpec: "e2-medium",
    },
    shortLabelOverrides: [] as ReadonlyArray<{ readonly match: string; readonly label: string; readonly labelEn?: string }>,
  },
  homeInfra: {
    enabled: true,
    defaultOwnerEmail: "",
    staleThresholdMinutes: 15,
    criticalNodeIds: [],
  },
  autoCast: {
    enabled: true,
    defaultOwnerEmail: "",
    staleRunningMinutes: 25,
    pageTitleEn: "Content Pipeline · Status",
    pageTitle: "Content Pipeline · Status · Acme Lab",
  },
} as const;
