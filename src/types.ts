export type ServiceVisibility = "public" | "private";
export type RegionId = "sv" | "hk" | "gcp" | "edge" | (string & {});
export type ServiceTier = "p0" | "p1" | "p2";
export type ServiceGroupId =
  | "core-sv"
  | "hk-assist"
  | "hk-relay-pack"
  | "gcp-runtime"
  | "tw-backups"
  | "ci-runners"
  | "edge-portal"
  | (string & {});

export type RegionSectionLayout =
  | "service-list"
  | "compact-toggle-list"
  | "relay-tile-grid"
  | "backup-pack"
  | "runner-pack";

export interface RegionSectionSpec {
  group: ServiceGroupId;
  layout: RegionSectionLayout;
  compactRows?: boolean;
  adminBadge?: string;
  adminTitle?: string;
  publicTitle?: string;
  metaRight?: string;
}

export interface MonitoredHostSpec {
  id: string;
  legacyAliases?: readonly string[];
  region: RegionId;
  tier: ServiceTier;
  dataSourceKey: string;
  dataSourceLabel: string;
  title: string;
  specTag: string;
  toggleLabel: string;
  lighthouse?: {
    instanceId: string;
    region: string;
  };
  thresholds: {
    memWarnMib: number;
    diskWarnGib: number;
    load15Warn: number;
    swapWarnMib?: number;
    burstTotalMbps?: number;
    burstHourGib?: number;
  };
  showSwapAndCertDetails?: boolean;
  showDlCacheDetails?: boolean;
}

export interface EdgeCapabilitiesSnapshot {
  emailProvider: "cloudflare_send_email" | "cloudflare_with_resend_fallback" | "resend" | "unconfigured";
  tencentBillingConfigured: boolean;
  apnsConfigured: boolean;
  oidcConfigured: boolean;
  edgeCacheAvailable: boolean;
}

export type RuntimeCapabilityState =
  | "ready_local"
  | "ready_edge_federated"
  | "optional_unconfigured"
  | "missing_required";

export interface RuntimeEnvironmentItem {
  id: string;
  label: string;
  category: "security" | "auth" | "alerts" | "collectors" | "storage";
  placementRule: "shared_both" | "primary_only" | "primary_or_edge" | "optional";
  state: RuntimeCapabilityState;
  activeHost: "primary" | "edge" | "both" | "none";
  envKeys: readonly string[];
  detail: string;
}

export interface RuntimeEnvironmentReport {
  architecture: "dual-cloud" | "single-runtime";
  primaryRuntime: string;
  edgeFederated: boolean;
  items: RuntimeEnvironmentItem[];
}
export type HealthState = "operational" | "degraded" | "outage" | "unknown";
export type BillingStatusTag = "active" | "refunded_recycling" | "grant_covered" | "free_tier";

export interface Env {
  DB: D1Database;
  APP_ORIGIN: string;
  OIDC_ISSUER: string;
  OIDC_CLIENT_ID: string;
  ALLOWED_ADMIN_EMAILS?: string;
  HOME_INFRA_OWNER_EMAIL?: string;
  HOME_INFRA_INGEST_TOKEN?: string;
  GCP_PROJECT_ID: string;
  GCP_BILLING_ACCOUNT_ID: string;
  GCP_BACKUP_BUCKET: string;
  GCP_COMPUTE_ZONE: string;
  GITHUB_RUNNER_REPOS: string;
  TENCENT_MONTHLY_BUDGET_CNY: string;
  SESSION_SECRET: string;
  INGEST_TOKEN: string;
  OIDC_CLIENT_SECRET?: string;
  ADMIN_ACCESS_TOKEN?: string;
  ADMIN_TOKEN_EMAIL?: string;
  GCP_READONLY_SA_JSON?: string;
  TENCENTCLOUD_BILLING_SECRET_ID?: string;
  TENCENTCLOUD_BILLING_SECRET_KEY?: string;
  GITHUB_RUNNERS_TOKEN?: string;
  ALERT_EMAIL?: SendEmail;
  ALERT_EMAIL_FROM?: string;
  ALERT_EMAIL_API_KEY?: string;
  APNS_TEAM_ID?: string;
  APNS_KEY_ID?: string;
  APNS_PRIVATE_KEY?: string;
  APNS_BUNDLE_ID?: string;
  APNS_SANDBOX?: string;
  RUNTIME_KIND?: string;
  ALLOWED_ORIGINS?: string;
  PRIMARY_ORIGIN?: string;
  PRIMARY_PROXY_SECRET?: string;
  PRIMARY_HANDLE_AUTH?: string;
  PRIMARY_TIMEOUT_MS?: string;
  CRON_SECRET?: string;
  GCP_USE_METADATA_AUTH?: string;
  STATE_GCS_BUCKET?: string;
  STATE_GCS_OBJECT?: string;
}

export interface RegionMeta {
  id: RegionId;
  priority: number;
  name: string;
  publicName?: string;
  tierLabel: string;
  publicTierLabel?: string;
  roleBadge?: string;
  subtitle: string;
  publicSubtitle?: string;
  costSummaryPublic?: string;
  costSummaryPrivate?: string;
  billingCycle?: string;
  expiresAt?: string;
  badgeTone?: "ok" | "neutral";
  sections?: readonly RegionSectionSpec[];
}

export interface ServiceDefinition {
  id: string;
  name: string;
  publicName?: string;
  region: RegionId;
  tier: ServiceTier;
  group: ServiceGroupId;
  optional?: boolean;
  visibility: ServiceVisibility;
  kind: "http" | "push_probe" | "gcp_backup" | "gcp_compute" | "gcp_cloudrun" | "github_runner";
  endpoint?: string;
  url?: string;
  expectedStatuses?: number[];
  expectedIps?: readonly string[];
  degradedLatencyMs?: number;
  parseDlHealthz?: boolean;
  pushHost?: string;
  pushProbeKey?: string;
  backupPrefix?: string;
  runnerMatch?: string;
  description: string;
  publicDescription?: string;
}

export interface BillingBaselineItem {
  id: string;
  region: RegionId;
  provider: string;
  resourceName: string;
  resourceId?: string;
  spec: string;
  billingModel: string;
  monthlyCnyEstimate: number;
  monthlyUsdEstimate?: number;
  currencyLabel: string;
  expiresAt: string;
  autoRenew: boolean;
  statusTag: BillingStatusTag;
  notes: string;
}

export interface ServiceCheckRecord {
  serviceId: string;
  checkedAt: string;
  ok: boolean;
  state: HealthState;
  statusCode: number;
  latencyMs: number;
  detail: Record<string, unknown>;
}

export interface RollupDay {
  dayUtc: string;
  totalChecks: number;
  okChecks: number;
  degradedChecks: number;
  failChecks: number;
  avgLatencyMs: number;
  maxLatencyMs: number;
  state: HealthState;
  uptimePct: number | null;
}

export interface IncidentItem {
  id: number;
  serviceId: string;
  serviceName: string;
  visibility: ServiceVisibility;
  severity: "major" | "minor";
  status: "open" | "resolved";
  startedAt: string;
  resolvedAt: string | null;
  title: string;
  summary: string;
  failStreak: number;
}

export interface DlProductStats {
  cachedFiles: number;
  cacheBytes: number;
  requestsTotal: number;
  cacheHits: number;
  cacheMisses: number;
  cacheStale: number;
  cacheBypasses: number;
  upstreamErrors: number;
  bytesServed: number;
}

export interface HostNetworkMetrics {
  iface: string;
  rxBytes: number;
  txBytes: number;
  rxMbps?: number | null;
  txMbps?: number | null;
  todayRxGib?: number;
  todayTxGib?: number;
  monthRxGib?: number;
  monthTxGib?: number;
  hourTotalGib?: number;
  tcpOutSegs?: number;
  tcpRetransSegs?: number;
  tcpRetransPct?: number | null;
  tcpEstab?: number;
  maxSendQBytes?: number;
  congestedSockets?: number;
  minBbrBwMbps?: number | null;
}

export interface HostTelemetryPayload {
  hostId: string;
  region: RegionId;
  collectedAt: string;
  verdict?: string;
  host: {
    load1: number;
    load5: number;
    load15: number;
    memTotalMib: number;
    memAvailableMib: number;
    memUsedMib: number;
    zramUsedMib?: number;
    diskSwapUsedMib?: number;
    psiMemoryAvg300?: number;
    diskFreeGib: number;
    diskUsedPct: number;
    eth0RxBytes?: number;
    eth0TxBytes?: number;
  };
  network?: HostNetworkMetrics;
  containers?: Record<
    string,
    {
      running: boolean;
      health: string;
      restarts: number;
      oomKilled: boolean;
      memMib?: number;
      memLimitMib?: number;
      cpuPct?: number;
    }
  >;
  probes?: Record<string, { ok: boolean; code: number; ms: number }>;
  dlCache?: {
    cacheBytes: number;
    cachedFiles: number;
    diskAvailBytes: number;
    writesPausedLowDisk: boolean;
    rateLimited429: number;
    products: Record<string, DlProductStats>;
  };
  gatewayProbe?: {
    target: string;
    ok: boolean;
    httpCode: number;
    latencyMs: number;
    certDaysLeft: number;
    checkedAt: string;
  };
  alerts?: Record<string, string>;
}

export interface TencentTrafficPackageItem {
  hostId: string;
  instanceId: string;
  region: string;
  totalBytes: number;
  usedBytes: number;
  remainingBytes: number;
  usedPct: number;
  startTime?: string;
  endTime?: string;
  status?: string;
}

export interface TencentBillingSnapshot {
  updatedAt: string;
  sourceMode: "live_api" | "manual_snapshot" | "baseline";
  apiConfigured: boolean;
  lastError?: string;
  month: string;
  monthlyBudgetCny: number;
  balanceCny: number | null;
  monthSpendCny: number | null;
  fixedMonthlyCny: number;
  idleMonthlyCny: number;
  productBreakdown: Array<{
    productName: string;
    realCostCny: number;
  }>;
  trafficPackages?: TencentTrafficPackageItem[];
  snapshotNote: string;
}

export interface GcpBillingSnapshot {
  updatedAt: string;
  sourceMode: "live_api" | "baseline";
  apiConfigured: boolean;
  lastError?: string;
  billingAccountId: string;
  monthlyGrantUsd: number;
  grantValidUntil: string;
  budgetAmountUsd: number | null;
  estimatedMonthUsd: number;
  netOutOfPocketUsd: number;
  spotVmCount: number;
  spotVmSpec: string;
  backupTotalBytes: number;
  backupObjectCount: number;
  breakdown: Array<{
    item: string;
    estimatedUsd: number;
    detail: string;
  }>;
  snapshotNote: string;
}

export interface DegradedModeInfo {
  reason: "d1_quota_exceeded";
  message: string;
  resetsAtUtc: string;
}

export interface UserSession {
  sub: string;
  email: string;
  name: string;
  role: string;
  notificationEmail?: string | null;
  notificationEmailVerified?: boolean;
  expiresAt: string;
}

export interface OplLinkPushTarget {
  id: string;
  name: string;
  apnsToken: string;
  publicKey: string;
  sandbox: boolean;
  enabled: boolean;
  updatedAt?: string;
  source?: "opl_cloud" | "qr_bind" | "manual" | "ingest";
  accountEmail?: string;
}

export interface OplLinkBoundAccount {
  email: string;
  actorId?: string;
  lastSyncedAt?: string | null;
  deviceCount?: number;
  lastError?: string | null;
}

export interface AlertSettings {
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
    targets: OplLinkPushTarget[];
  };
  webhook: {
    enabled: boolean;
    url: string;
  };
}

export interface AlertDeliveryRecord {
  id: number;
  createdAt: string;
  eventType: "incident_open" | "incident_resolved" | "test";
  serviceId: string | null;
  channel: "email" | "opl_link_push" | "webhook";
  targetSummary: string;
  status: "sent" | "partial" | "failed" | "skipped";
  detail: string;
}

export interface IncidentTransition {
  eventType: "incident_open" | "incident_resolved";
  serviceId: string;
  serviceName: string;
  tier: ServiceTier;
  region: RegionId;
  visibility: ServiceVisibility;
  severity: "major" | "minor";
  statusCode: number;
  latencyMs: number;
  summary: string;
  occurredAt: string;
}

export interface AlertChannelStatus {
  email: {
    ready: boolean;
    provider: "cloudflare_send_email" | "cloudflare_with_resend_fallback" | "resend" | "unconfigured";
    detail: string;
  };
  oplLinkPush: {
    ready: boolean;
    apnsConfigured: boolean;
    targetCount: number;
    enabledTargetCount: number;
    detail: string;
  };
  webhook: {
    ready: boolean;
    detail: string;
  };
}

export interface HomeInfraWanSummary {
  status: string;
  downloadMbps: number | null;
  uploadMbps: number | null;
  latencyMs: number | null;
  clients: number | null;
  source?: string;
  updatedAt?: string;
  ispName?: string;
  uptimePct?: number | null;
  packetLossPct?: number | null;
  speedtestDownMbps?: number | null;
  speedtestUpMbps?: number | null;
  speedtestAt?: string;
}

export interface HomeInfraLocalNode {
  id: string;
  name: string;
  category: "pve" | "router" | "nas" | "gateway" | "power" | "service";
  ip: string;
  ok: boolean;
  state: HealthState;
  latencyMs?: number;
  summary: string;
  metrics?: Record<string, string | number | boolean | null>;
}

export interface HomeInfraPveHostVitals {
  id: string;
  nodeId: string;
  hostName: string;
  displayName: string;
  roleLabel: string;
  ip: string;
  isCollector?: boolean;
  ok: boolean;
  state: HealthState;
  cpuPct?: number | null;
  load1: number;
  load5: number;
  load15: number;
  tempC?: number | null;
  memAvailMib: number;
  memTotalMib: number;
  diskUsedPct: number;
  uptimeSec?: number | null;
  guests?: Array<{ vmid: string; name: string; status: string }>;
}

export interface HomeInfraSiteDevice {
  name: string;
  model: string;
  shortname: string;
  ip?: string;
  status: string;
  version?: string;
  productLine?: string;
}

export interface HomeInfraSiteWanMetrics {
  ispName?: string;
  externalIp?: string;
  uptimePct?: number | null;
  avgLatencyMs?: number | null;
  maxLatencyMs?: number | null;
  packetLossPct?: number | null;
  speedtestDownMbps?: number | null;
  speedtestUpMbps?: number | null;
  speedtestAt?: string;
  txRetryPct?: number | null;
  clients?: number | null;
}

export interface HomeInfraSiteSummary {
  id: string;
  name: string;
  model: string;
  state: HealthState;
  connected: boolean;
  managedFriend?: boolean;
  version?: string;
  wanSummary?: string;
  wanMetrics?: HomeInfraSiteWanMetrics;
  deviceTotal: number;
  deviceOnline: number;
  coreDevices: HomeInfraSiteDevice[];
  devices: HomeInfraSiteDevice[];
}

export interface HomeInfraBackupSummary {
  name: string;
  ok: boolean;
  latestFile?: string | null;
  ageHours?: number | null;
  sizeBytes?: number | null;
  detail: string;
}

export interface HomeInfraPayload {
  collectorHost: string;
  collectedAt: string;
  wan?: HomeInfraWanSummary;
  localNodes: HomeInfraLocalNode[];
  sites: HomeInfraSiteSummary[];
  backups: HomeInfraBackupSummary[];
  pveHosts?: HomeInfraPveHostVitals[];
  collector?: {
    load1: number;
    load5: number;
    load15: number;
    tempC?: number | null;
    memAvailMib: number;
    memTotalMib: number;
    diskUsedPct: number;
  };
}

export interface HomeInfraStoredSnapshot extends HomeInfraPayload {
  receivedAt: string;
  derivedState: HealthState;
}

export interface HomeInfraHistoryDay {
  dayUtc: string;
  totalTicks: number;
  okTicks: number;
  degradedTicks: number;
  offlineTicks: number;
}

export interface HomeInfraDeadmanEvent {
  at: string;
  kind: "stale_alert" | "recovered" | "test";
  status: "sent" | "partial" | "failed" | "skipped";
  summary: string;
  detail: string;
}

export interface HomeInfraDeadmanState {
  status: "idle" | "ok" | "stale";
  staleSince: string | null;
  lastAlertAt: string | null;
  lastRecoveryAt: string | null;
  recentEvents: HomeInfraDeadmanEvent[];
}

export interface HomeInfraView {
  ownerEmail: string;
  staleThresholdMinutes: number;
  staleMinutes: number | null;
  isStale: boolean;
  overallState: HealthState;
  snapshot: HomeInfraStoredSnapshot | null;
  history: HomeInfraHistoryDay[];
  deadman: HomeInfraDeadmanState;
}
