import type {
  AlertChannelStatus,
  AlertDeliveryRecord,
  AutoCastNavSummary,
  AutoCastView,
  BillingBaselineItem,
  DegradedModeInfo,
  GcpBillingSnapshot,
  HealthState,
  HomeInfraNavSummary,
  HomeInfraView,
  HostNetworkMetrics,
  HostTelemetryPayload,
  OplLinkBoundAccount,
  PrivateSpacesNavSummary,
  RegionId,
  RegionSectionSpec,
  RollupDay,
  RuntimeEnvironmentReport,
  ServiceDefinition,
  ServiceGroupId,
  ServiceTier,
  SharedSpaceRole,
  SharedSpaceSummaryItem,
  SharedSpaceVisibilityMode,
  TencentBillingSnapshot,
  TencentTrafficPackageItem,
  UserSession,
} from "../../src/types.ts";

export type {
  AlertChannelStatus,
  AlertDeliveryRecord,
  AutoCastNavSummary,
  AutoCastView,
  BillingBaselineItem,
  DegradedModeInfo,
  GcpBillingSnapshot,
  HealthState,
  HomeInfraNavSummary,
  HomeInfraView,
  HostNetworkMetrics,
  HostTelemetryPayload,
  OplLinkBoundAccount,
  PrivateSpacesNavSummary,
  RegionId,
  RegionSectionSpec,
  RollupDay,
  RuntimeEnvironmentReport,
  ServiceGroupId,
  ServiceTier,
  SharedSpaceRole,
  SharedSpaceSummaryItem,
  SharedSpaceVisibilityMode,
  TencentBillingSnapshot,
  TencentTrafficPackageItem,
};

export type ActiveView = "status" | "fleet" | "home-infra" | "autocast" | "alerts" | "new-space" | `space:${string}`;

export interface ServiceView {
  id: string;
  name: string;
  nameEn?: string;
  region: RegionId;
  tier: ServiceTier;
  group: ServiceGroupId;
  optional?: boolean;
  visibility: "public" | "private";
  kind: ServiceDefinition["kind"] | string;
  endpoint?: string;
  probeTag?: string;
  probeTagEn?: string;
  description: string;
  descriptionEn?: string;
  state: HealthState;
  ok: boolean;
  statusCode: number;
  latencyMs: number;
  checkedAt: string | null;
  detail: Record<string, unknown>;
  uptimePct: number | null;
  bars: RollupDay[];
}

export interface RegionView {
  id: RegionId;
  priority: number;
  name: string;
  nameEn?: string;
  tierLabel: string;
  tierLabelEn?: string;
  roleBadge?: string;
  roleBadgeEn?: string;
  subtitle: string;
  subtitleEn?: string;
  costSummary?: string;
  costSummaryEn?: string;
  billingCycle?: string;
  billingCycleEn?: string;
  expiresAt?: string | null;
  badgeTone?: "ok" | "neutral";
  sections?: readonly RegionSectionSpec[];
}

export interface IncidentView {
  id: number;
  serviceId: string;
  serviceName: string;
  serviceNameEn?: string;
  visibility: string;
  severity: "major" | "minor";
  status: "open" | "resolved";
  startedAt: string;
  resolvedAt: string | null;
  title: string;
  summary: string;
  failStreak: number;
}

export interface HealthOverview {
  overallState: HealthState;
  coreState: HealthState;
  auxAlertCount: number;
  activeOnline: number;
  activeTotal: number;
}

export interface StatusResponse {
  authenticated: boolean;
  isAdmin?: boolean;
  canCreateSharedSpace?: boolean;
  user?: UserSession;
  sharedSpaces?: SharedSpaceSummaryItem[];
  privateSpacesSummary?: PrivateSpacesNavSummary;
  homeInfra?: HomeInfraView;
  autoCast?: AutoCastView;
  windowDays: number;
  generatedAt: string;
  overallState: HealthState;
  healthOverview?: HealthOverview;
  regions: RegionView[];
  services: ServiceView[];
  incidents: IncidentView[];
  hosts?: Record<string, HostTelemetryPayload>;
  billing?: {
    tencent: TencentBillingSnapshot;
    gcp: GcpBillingSnapshot;
    baselineItems: BillingBaselineItem[];
  };
  dataSources?: Record<
    string,
    {
      configured?: boolean;
      ok?: boolean;
      updatedAt?: string | null;
      sourceMode?: string;
      lastError?: string | null;
      alertsCount?: number;
    }
  >;
  auth: {
    providerName: string;
    loginUrl: string;
    logoutUrl?: string;
  };
  runtimeEnv?: RuntimeEnvironmentReport;
  degradedMode?: DegradedModeInfo;
}

export interface RedactedPushTarget {
  id: string;
  name: string;
  tokenPreview: string;
  publicKeyPreview: string;
  sandbox: boolean;
  enabled: boolean;
  updatedAt?: string;
  source?: string;
  accountEmail?: string;
}

export interface AdminAlertsResponse {
  settings: {
    enabled: boolean;
    minTier: ServiceTier;
    notifyOnDegraded: boolean;
    notifyOnRecovery: boolean;
    cooldownMinutes: number;
    email: {
      enabled: boolean;
      fromAddress: string;
      fromName: string;
      recipients: string[];
    };
    oplLinkPush: {
      enabled: boolean;
      boundAccounts: OplLinkBoundAccount[];
      targets: RedactedPushTarget[];
    };
    webhook: {
      enabled: boolean;
      hasUrl: boolean;
      urlPreview: string;
    };
  };
  channels: AlertChannelStatus;
  deliveries: AlertDeliveryRecord[];
  suggestedEmail?: {
    email: string;
    verified: boolean;
    source: string;
  } | null;
}
