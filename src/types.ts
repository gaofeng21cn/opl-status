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
  adminBadgeEn?: string;
  adminTitle?: string;
  adminTitleEn?: string;
  publicTitle?: string;
  publicTitleEn?: string;
  metaRight?: string;
}

export interface MonitoredHostSpec {
  id: string;
  legacyAliases?: readonly string[];
  region: RegionId;
  tier: ServiceTier;
  dataSourceKey: string;
  dataSourceLabel: string;
  dataSourceLabelEn?: string;
  title: string;
  titleEn?: string;
  specTag: string;
  toggleLabel: string;
  toggleLabelEn?: string;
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
    retransWarnPct?: number;
    retransMinOutSegs?: number;
    retransStreakRequired?: number;
    sendqWarnBytes?: number;
    sendqStreakRequired?: number;
    sendqMinCongestedSockets?: number;
    resolveStreakRequired?: number;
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
  labelEn?: string;
  category: "security" | "auth" | "alerts" | "collectors" | "storage";
  placementRule: "shared_both" | "primary_only" | "primary_or_edge" | "optional";
  state: RuntimeCapabilityState;
  activeHost: "primary" | "edge" | "both" | "none";
  envKeys: readonly string[];
  detail: string;
  detailEn?: string;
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
  ASSETS?: Fetcher;
  APP_ORIGIN: string;
  OIDC_ISSUER: string;
  OIDC_CLIENT_ID: string;
  ALLOWED_ADMIN_EMAILS?: string;
  HOME_INFRA_OWNER_EMAIL?: string;
  HOME_INFRA_OWNER_SUB?: string;
  HOME_INFRA_INGEST_TOKEN?: string;
  AUTOCAST_INGEST_TOKEN?: string;
  TENANT_VAULT_KEY?: string;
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
  nameEn?: string;
  publicName?: string;
  publicNameEn?: string;
  tierLabel: string;
  tierLabelEn?: string;
  publicTierLabel?: string;
  publicTierLabelEn?: string;
  roleBadge?: string;
  roleBadgeEn?: string;
  subtitle: string;
  subtitleEn?: string;
  publicSubtitle?: string;
  publicSubtitleEn?: string;
  costSummaryPublic?: string;
  costSummaryPublicEn?: string;
  costSummaryPrivate?: string;
  costSummaryPrivateEn?: string;
  billingCycle?: string;
  billingCycleEn?: string;
  expiresAt?: string;
  badgeTone?: "ok" | "neutral";
  sections?: readonly RegionSectionSpec[];
}

export interface ServiceDefinition {
  id: string;
  name: string;
  nameEn?: string;
  publicName?: string;
  publicNameEn?: string;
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
  minFailStreak?: number;
  parseDlHealthz?: boolean;
  pushHost?: string;
  pushProbeKey?: string;
  backupPrefix?: string;
  runnerMatch?: string;
  probeTag?: string;
  probeTagEn?: string;
  description: string;
  descriptionEn?: string;
  publicDescription?: string;
  publicDescriptionEn?: string;
}

export interface BillingBaselineItem {
  id: string;
  region: RegionId;
  provider: string;
  providerEn?: string;
  resourceName: string;
  resourceNameEn?: string;
  resourceId?: string;
  spec: string;
  specEn?: string;
  billingModel: string;
  billingModelEn?: string;
  monthlyCnyEstimate: number;
  monthlyUsdEstimate?: number;
  currencyLabel: string;
  currencyLabelEn?: string;
  expiresAt: string;
  expiresAtEn?: string;
  autoRenew: boolean;
  statusTag: BillingStatusTag;
  notes: string;
  notesEn?: string;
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
  serviceNameEn?: string;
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
  hotBytes?: number;
  heavyBytes?: number;
  requestsTotal: number;
  cacheHits: number;
  cacheMisses: number;
  cacheStale: number;
  cacheBypasses: number;
  upstreamErrors: number;
  bytesServed: number;
  windowRequests?: number;
  windowCacheHits?: number;
  windowCacheStale?: number;
  windowCacheMisses?: number;
  windowCacheBypasses?: number;
  windowBytesServed?: number;
}

export interface DlPrewarmStats {
  enabled: boolean;
  githubTokenConfigured?: boolean;
  githubAuthStatus?: string;
  githubAuthFallbacksTotal?: number;
  githubLastAuthError?: string;
  githubRateLimit?: number;
  githubRateRemaining?: number;
  githubRateResetAt?: string;
  githubTokenExpiresAt?: string;
  active?: boolean;
  queued?: boolean;
  intervalSeconds?: number;
  leadSeconds?: number;
  debounceMs?: number;
  runsTotal: number;
  asyncTriggersTotal?: number;
  lastTriggerSource?: string;
  lastRunAt?: string;
  lastDurationMs: number;
  checkedTargets?: number;
  warmedFiles?: number;
  renewedFiles?: number;
  freshFiles?: number;
  skippedFiles?: number;
  failedTargets: number;
  bytesFetched?: number;
  lastError?: string;
  windowRuns?: number;
  windowAsyncTriggers?: number;
  windowBytesFetched?: number;
  windowGithubAuthFallbacks?: number;
  windowMinGithubRemaining?: number;
  windowMaxDurationMs?: number;
  windowErrorSamples?: number;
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
    uptimeSeconds?: number;
    cacheBytes: number;
    maxBytes?: number;
    hotBytes?: number;
    hotMaxBytes?: number;
    heavyBytes?: number;
    heavyMaxBytes?: number;
    cachedFiles: number;
    routeCount?: number;
    keepVersions?: number;
    warmOnRange?: boolean;
    swrEnabled?: boolean;
    windowHours?: number;
    diskAvailBytes: number;
    writesPausedLowDisk: boolean;
    rateLimited429: number;
    prewarm?: DlPrewarmStats;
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

export type TencentBalanceSourceMode = "live_api" | "bill_derived" | "manual_snapshot" | "baseline";

export interface TencentBalanceAnchor {
  date: string;
  month: string;
  balanceCny: number;
  monthSpendCny: number;
}

export interface TencentBillingSnapshot {
  updatedAt: string;
  sourceMode: "live_api" | "manual_snapshot" | "baseline";
  balanceSourceMode?: TencentBalanceSourceMode;
  spendSourceMode?: "live_api" | "manual_snapshot" | "baseline";
  balanceAnchor?: TencentBalanceAnchor;
  settledMonthSpend?: Record<string, number>;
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
  segment?: string;
  isAdmin?: boolean;
  isInternal?: boolean;
  notificationEmail?: string | null;
  notificationEmailVerified?: boolean;
  expiresAt: string;
}

export type TenantIngestScope = "home_infra" | "autocast";

export interface TenantIngestTokenInfo {
  id: string;
  prefix: string;
  label: string;
  scopes: TenantIngestScope[];
  createdAt: string;
  lastUsedAt: string | null;
}

export interface TenantSpaceRecord {
  tenantSub: string;
  tenantEmail: string;
  displayName: string;
  staleThresholdMinutes: number;
  autocastStaleMinutes: number;
  alertsEnabled: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface TenantSpaceView {
  tenantSub: string;
  tenantEmail: string;
  displayName: string;
  staleThresholdMinutes: number;
  autocastStaleMinutes: number;
  alertsEnabled: boolean;
  encryption: "AES-256-GCM";
  tokens: TenantIngestTokenInfo[];
}

export interface PrivateTopologyRoleRule {
  shortname?: string;
  nameIncludes?: string;
  nameStartsWith?: string;
  productLine?: string;
  role:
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
    | "ap-2603";
}

export interface PrivateTopologyOverride {
  home?: Record<string, unknown>;
  apRegistry?: Record<
    string,
    { assetId: string; displayName: string; roleBadge: string; uplinkLabel: string; summary: string }
  >;
  lab?: Record<string, unknown>;
  hospital?: Record<string, unknown>;
  partner?: Record<string, unknown>;
  siteDisplayNames?: Record<string, string>;
  roleRules?: PrivateTopologyRoleRule[];
  apGroupPrefixes?: {
    wiredA?: string;
    wiredB?: string;
  };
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
    minTier?: ServiceTier;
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
  openedSeverity?: "major" | "minor";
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

export type HomeInfraDomainHealth = "ok" | "degraded" | "stale" | "unavailable";

export interface HomeInfraDomainStatus {
  collectedAt?: string | null;
  status: HomeInfraDomainHealth;
  staleAfterSec?: number;
  error?: string;
  ageSec?: number | null;
}

export interface HomeInfraSchedulerPartition {
  id: string;
  name?: string;
  displayName: string;
  isDefault?: boolean;
  isSubsetOf?: string | null;
  kind?: "cpu" | "gpu" | "mixed" | string;
  state?: string;
  nodeIds: string[];
  onlineNodes: number;
  totalNodes: number;
  allocCores: number;
  idleCores: number;
  downCores?: number;
  totalCores: number;
  totalGpus?: number;
  runningJobs: number;
  pendingJobs: number;
  preemptibleJobs?: number;
}

export interface HomeInfraSchedulerNode {
  state: string;
  partitions: string[];
  allocCores?: number;
  idleCores?: number;
  totalCores?: number;
}

export interface HomeInfraSchedulerSummary {
  kind: string;
  ok: boolean;
  state: HealthState | string;
  summary?: string;
  totalCores?: number;
  allocCores?: number;
  idleCores?: number;
  downCores?: number;
  partitions: HomeInfraSchedulerPartition[];
  nodes?: Record<string, HomeInfraSchedulerNode>;
}

export interface HomeInfraHardwareGroup {
  id: string;
  displayName: string;
  kind: "accelerator" | "cpu" | "gpu" | string;
  nodeIds: string[];
  specSummary?: string;
}

export type HomeInfraHostPowerState = "online" | "sleeping" | "offline";

export type HomeInfraGpuState =
  | "free"
  | "active"
  | "hold"
  | "service"
  | "reserved"
  | "offline";

export interface HomeInfraGpuOwnerDetail {
  userId: string;
  displayName: string;
  vramMib: number;
  source: string;
  jobId?: string;
  serviceName?: string;
}

export interface HomeInfraGpuVital {
  index: number;
  name: string;
  vendor?: "nvidia" | "apple" | "amd" | "ascend" | "ppu" | "cambricon" | "other";
  state?: HomeInfraGpuState;
  utilPct?: number | null;
  utilPct10mAvg?: number | null;
  vramUsedMib?: number | null;
  vramTotalMib?: number | null;
  tempC?: number | null;
  powerW?: number | null;
  powerLimitW?: number | null;
  fanPct?: number | null;
  memoryPressure?: "normal" | "warn" | "critical" | (string & {}) | null;
  activeProcs?: number | null;
  ownerDetails?: HomeInfraGpuOwnerDetail[];
  owners?: string[];
}

export type HomeInfraStorageCapacityState =
  | "healthy"
  | "elevated"
  | "high_watermark"
  | "critical"
  | "readonly";

export interface HomeInfraStorageVolume {
  id: string;
  mount: string;
  label?: string;
  shortTitle?: string;
  fullTitle?: string;
  capacityLabel?: string;
  healthTag?: string;
  onlineNodes?: number | null;
  totalNodes?: number | null;
  usedGib: number;
  totalGib: number;
  usedPct: number;
  hostName?: string;
  sharedKey?: string;
  poolRole?: "ai_primary" | "bio_active" | "cold_archive" | "local_scratch";
  missionTag?: string;
  missionSummary?: string;
  capacityState?: HomeInfraStorageCapacityState;
  nearFullOsds?: number;
  guidance?: string;
  readOnly?: boolean;
}

export interface HomeInfraUserStorageItem {
  label: string;
  usedGib: number;
  sharedKey?: string;
}

export interface HomeInfraUserHostUsage {
  cpuCores: number;
  memGib: number;
  gpuCards: number;
  gpuVramMib: number;
  procCount: number;
  topCommand?: string;
  source?: string;
  jobIds?: string[];
}

export interface HomeInfraUserResourceUsage {
  userId?: string;
  account?: string;
  displayName?: string;
  user: string;
  cpuCoresUsed: number;
  cpuPct: number;
  memUsedGib: number;
  aiCardCount: number;
  aiVramUsedGib: number;
  storageUsedGib: number | null;
  storageBreakdown?: HomeInfraUserStorageItem[];
  procCount: number;
  activeHosts: string[];
  hostUsage?: Record<string, HomeInfraUserHostUsage>;
  topCommand?: string;
}

export interface HomeInfraLocalNode {
  id: string;
  name: string;
  nameEn?: string;
  category: "pve" | "router" | "nas" | "gateway" | "power" | "service";
  ip: string;
  ok: boolean;
  state: HealthState;
  powerState?: HomeInfraHostPowerState;
  sleepingSince?: string | null;
  remoteUrl?: string;
  latencyMs?: number;
  summary: string;
  summaryEn?: string;
  collectorHost?: string;
  metrics?: Record<string, string | number | boolean | null>;
}

export interface HomeInfraPveHostVitals {
  id: string;
  nodeId: string;
  sortOrder?: number;
  hostName: string;
  displayName: string;
  displayNameEn?: string;
  roleLabel: string;
  roleLabelEn?: string;
  hardwareGroup?: string;
  nodeMode?: "interactive" | "inference_service";
  sshCommand?: string;
  serviceSummary?: string;
  serviceSummaryEn?: string;
  ip: string;
  collectorHost?: string;
  lastSeenAt?: string;
  staleMinutes?: number | null;
  isCollector?: boolean;
  ok: boolean;
  state: HealthState;
  powerState?: HomeInfraHostPowerState;
  sleepingSince?: string | null;
  wakeCapable?: boolean;
  wakeHint?: string;
  wakeHintEn?: string;
  remoteUrl?: string;
  remoteLabel?: string;
  remoteLabelEn?: string;
  osLabel?: string;
  chipModel?: string;
  memoryPressure?: "normal" | "warn" | "critical" | (string & {}) | null;
  cpuCoresTotal?: number | null;
  cpuUtilPct1m?: number | null;
  cpuPct?: number | null;
  load1: number;
  load5: number;
  load15: number;
  tempC?: number | null;
  memAvailMib: number;
  memTotalMib: number;
  diskUsedPct: number;
  diskFreeGib?: number | null;
  diskTotalGib?: number | null;
  netRxMbps?: number | null;
  netTxMbps?: number | null;
  netIface?: string;
  activeSessions?: number | null;
  agentTps?: number | null;
  uptimeSec?: number | null;
  scheduler?: HomeInfraSchedulerNode;
  gpus?: HomeInfraGpuVital[];
  storageVolumes?: HomeInfraStorageVolume[];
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
  schemaVersion?: 1 | 2;
  collectorHost: string;
  collectedAt: string;
  domains?: {
    compute?: HomeInfraDomainStatus;
    scheduler?: HomeInfraDomainStatus;
    storage?: HomeInfraDomainStatus;
    [domain: string]: HomeInfraDomainStatus | undefined;
  };
  scheduler?: HomeInfraSchedulerSummary;
  hardwareGroups?: HomeInfraHardwareGroup[];
  wan?: HomeInfraWanSummary;
  foundationServices?: HomeInfraLocalNode[];
  localNodes: HomeInfraLocalNode[];
  sites: HomeInfraSiteSummary[];
  backups: HomeInfraBackupSummary[];
  nodes?: HomeInfraPveHostVitals[];
  pveHosts?: HomeInfraPveHostVitals[];
  storageVolumes?: HomeInfraStorageVolume[];
  userResources?: HomeInfraUserResourceUsage[];
  criticalNodeIds?: string[];
  topologyConfig?: PrivateTopologyOverride;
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

export interface TenantCloudTargetItem {
  name: string;
  url: string;
  category?: "service" | "gateway" | "router" | "nas" | "pve" | "power";
}

export interface TenantCloudTargetsConfig {
  siteName: string;
  targets: TenantCloudTargetItem[];
  updatedAt: string;
}

export type SharedSpaceVisibilityMode = "members_only" | "internal_members" | "all_authenticated";
export type SharedSpaceRole = "viewer" | "admin";

export interface SharedSpaceMemberItem {
  email: string;
  role: SharedSpaceRole;
  addedByEmail: string;
  updatedAt: string;
}

export interface SharedSpaceSummaryItem {
  slug: string;
  name: string;
  description: string;
  visibilityMode: SharedSpaceVisibilityMode;
  viewerDomains: string[];
  hideIpForViewers: boolean;
  myRole: SharedSpaceRole;
  canManage: boolean;
  overallState: HealthState;
  staleMinutes: number | null;
  isStale: boolean;
}

export interface SharedSpaceMeta {
  slug: string;
  name: string;
  description: string;
  visibilityMode: SharedSpaceVisibilityMode;
  viewerDomains: string[];
  hideIpForViewers: boolean;
  myRole: SharedSpaceRole;
  canManage: boolean;
  canDelete: boolean;
  createdByEmail: string;
  members?: SharedSpaceMemberItem[];
}

export interface HomeInfraView {
  tenantSub?: string;
  ownerEmail: string;
  staleThresholdMinutes: number;
  staleMinutes: number | null;
  isStale: boolean;
  overallState: HealthState;
  snapshot: HomeInfraStoredSnapshot | null;
  history: HomeInfraHistoryDay[];
  deadman: HomeInfraDeadmanState;
  tenantSpace?: TenantSpaceView;
  cloudTargets?: TenantCloudTargetsConfig | null;
  sharedSpace?: SharedSpaceMeta;
}

export type AutoCastStyleId = "papercut_theatre" | "paper_collage" | "clinical_evidence_stage" | (string & {});
export type AutoCastMediaKind = "video" | "image_carousel" | "article" | "deck_pdf" | "audio" | (string & {});
export type AutoCastEpisodeStage =
  | "live_verified"
  | "live_outdated"
  | "staged_pending_publish"
  | "local_sealed_only"
  | "planned";

export interface AutoCastConfigAttribute {
  key: string;
  label: string;
  labelEn?: string;
  value: string;
  valueEn?: string;
}

export interface AutoCastAccountBindings {
  workshopId?: string | null;
  publishStationId?: string | null;
  studioIds?: string[];
}

export interface AutoCastDashboardContract {
  panelTitle?: string;
  panelTitleEn?: string;
  itemUnit?: string;
  itemUnitEn?: string;
  seriesUnit?: string;
  seriesUnitEn?: string;
  openAttributes?: boolean;
}

export interface AutoCastMatrixChannelConfig {
  channelId: string;
  title: string;
  titleEn?: string;
  engineId?: string;
  mediaKind?: AutoCastMediaKind;
  durationProfile?: string;
}

export interface AutoCastWorkshopInfo {
  workshopId: string;
  name: string;
  nameEn?: string;
  capabilitySummary?: string;
  capabilitySummaryEn?: string;
  specialty?: string;
  specialtyEn?: string;
  accountIds: string[];
  studios?: string[];
  engines: string[];
  nodeSlot?: string | null;
  status?: "active" | "standby" | "planning" | (string & {});
  attributes?: AutoCastConfigAttribute[];
}

export interface AutoCastPublishStationInfo {
  stationId: string;
  name: string;
  nameEn?: string;
  capabilitySummary?: string;
  capabilitySummaryEn?: string;
  specialty?: string;
  specialtyEn?: string;
  accountIds: string[];
  nodeSlot?: string | null;
  runnerState?: "idle" | "running" | "stalled" | "paused";
  batchLabel?: string | null;
  screenLocked?: boolean;
  opencliDaemonActive?: boolean;
  online?: boolean;
  attributes?: AutoCastConfigAttribute[];
}

export interface AutoCastMatrixAccountConfig {
  accountId: string;
  displayName: string;
  displayNameEn?: string;
  status: "active" | "planning" | "paused" | (string & {});
  statusLabel?: string;
  statusLabelEn?: string;
  workshopId?: string;
  workshopName?: string;
  workshopNameEn?: string;
  publishStationId?: string;
  publishStationName?: string;
  publishStationNameEn?: string;
  bindings?: AutoCastAccountBindings;
  attributes?: AutoCastConfigAttribute[];
  primaryPlatform: string;
  secondaryPlatforms?: string[];
  audienceLabel?: string;
  audienceLabelEn?: string;
  engines?: string[];
  channels?: AutoCastMatrixChannelConfig[];
}

export interface AutoCastMatrixVaultInfo {
  vaultId: string;
  nasDevice?: string | null;
  totalVaultGib: number;
  totalTib?: number | null;
  freeTib?: number | null;
  studioScratchMib?: number | null;
  archiveBlueprintsMib?: number | null;
}

export interface AutoCastMatrixMeta {
  matrixId: string;
  registeredEngines: string[];
  dashboardContract?: AutoCastDashboardContract | null;
  vault?: AutoCastMatrixVaultInfo | null;
  workshops?: AutoCastWorkshopInfo[];
  publishStations?: AutoCastPublishStationInfo[];
  accounts: AutoCastMatrixAccountConfig[];
}

export interface AutoCastProductionEpisodeItem {
  episodeId: string;
  number: number;
  title: string;
  episodeDir: string;
  styleId: AutoCastStyleId;
  tier: "papercut_60s" | "papercut_longform" | "t1_vivid" | "legacy_collage" | (string & {});
  videoSha256: string | null;
  coverSha256: string | null;
  hasPackage: boolean;
  durationSeconds?: number | null;
  shotCount?: number | null;
  qaScore50?: number | null;
  updatedAt?: string | null;
}

export interface AutoCastProductionSeriesItem {
  seriesId: string;
  displayName: string;
  accountId?: string;
  channelId?: string;
  engineId?: string;
  mediaKind?: AutoCastMediaKind;
  topicId?: string;
  topicDomainId?: string;
  topicDomainLabel?: string;
  topicDomainLabelEn?: string;
  vaultBytes?: number;
  styleId: AutoCastStyleId;
  plannedCount: number;
  sealedCount: number;
  episodes: AutoCastProductionEpisodeItem[];
}

export interface AutoCastProductionPayload {
  collectorHost: string;
  collectedAt: string;
  matrixMeta?: AutoCastMatrixMeta | null;
  summary: {
    totalSeries: number;
    sealedSeriesCount?: number;
    planningSeriesCount?: number;
    planningEpisodesCount?: number;
    totalPlannedEpisodes: number;
    totalSealedEpisodes: number;
    papercutSeries: number;
    papercutEpisodes: number;
    t1VividEpisodes: number;
    collageEpisodes: number;
    catalogCheckOk: boolean;
    qualityDebtCount: number;
    latestWaveLabel?: string | null;
    latestWaveQaAvg?: number | null;
  };
  activeWave?: {
    wave: string;
    stage: string;
    completed: number;
    total: number;
    note?: string | null;
    updatedAt?: string | null;
  } | null;
  hostVitals?: {
    load1: number;
    memAvailGib?: number | null;
    diskFreeGib: number;
    diskUsedPct: number;
  };
  series: AutoCastProductionSeriesItem[];
}

export interface AutoCastStoredProductionSnapshot extends AutoCastProductionPayload {
  receivedAt: string;
}

export interface AutoCastLedgerEntry {
  accountId?: string;
  seriesDisplayName: string;
  episodeDir: string;
  noteId: string;
  styleId: AutoCastStyleId;
  status: string;
  videoSha256: string | null;
  coverSha256: string | null;
  updatedAt?: string | null;
}

export interface AutoCastPendingQueueItem {
  accountId?: string;
  kind: "first_publish" | "in_place_update";
  seriesDisplayName: string;
  episodeDir: string;
  title: string;
  wave?: string | null;
  bucket?: string | null;
  styleId?: AutoCastStyleId;
  noteId?: string | null;
  videoSha256?: string | null;
  syncedOnDisk?: boolean;
}

export interface AutoCastSeriesTrafficItem {
  accountId?: string;
  seriesDisplayName: string;
  noteCount: number;
  views: number;
  likes: number;
  collects: number;
  comments: number;
  shares: number;
  riseFans: number;
  avgViewTimeSec: number | null;
}

export interface AutoCastTopEpisodeTrafficItem {
  accountId?: string;
  platform?: string;
  seriesDisplayName: string;
  episode: string;
  title: string;
  noteId: string;
  views: number;
  likes: number;
  collects: number;
  comments?: number;
  riseFans: number;
  avgViewTimeSec: number | null;
  styleId?: AutoCastStyleId | null;
}

export interface AutoCastAccountPublishSnapshot {
  accountId: string;
  displayName: string;
  displayNameEn?: string;
  uid?: string;
  platform?: string;
  status?: "active" | "planning" | "paused" | (string & {});
  inventoryTotal: number;
  liveRows: number;
  verifiedRows: number;
  pendingFirstPublishCount: number;
  pendingUpdatesCount: number;
  runnerState?: "idle" | "running" | "stalled" | "paused";
  batchLabel?: string | null;
  totalViews: number;
  totalCollects: number;
  totalLikes: number;
  totalComments?: number;
  totalShares?: number;
  totalRiseFans: number;
  refreshedAt?: string | null;
}

export interface AutoCastPublishPayload {
  collectorHost: string;
  collectedAt: string;
  publishStations?: AutoCastPublishStationInfo[];
  account: {
    accountId?: string;
    name: string;
    nameEn?: string;
    uid: string;
    inventoryTotal: number;
  };
  accountsPublish?: Record<string, AutoCastAccountPublishSnapshot>;
  ledgerSummary: {
    totalLiveRows: number;
    prototypeLiveRows?: number;
    verifiedRows: number;
    papercutLiveRows: number;
    collageLiveRows: number;
    dupNotes: number;
    dupEpisodes: number;
    unresolvedTasks: number;
    failedTasksRecent: number;
    ledgerUpdatedAt?: string | null;
  };
  queues: {
    pendingFirstPublishCount: number;
    pendingFirstPublishWave?: string | null;
    pendingFirstPublishAuthorized: boolean;
    pendingFirstPublishItems: AutoCastPendingQueueItem[];
    pendingUpdatesCount: number;
    pendingUpdatesWave?: string | null;
    pendingUpdatesItems: AutoCastPendingQueueItem[];
  };
  runner: {
    state: "idle" | "running" | "stalled" | "paused";
    activeScript?: string | null;
    pid?: number | null;
    batchLabel?: string | null;
    completedInBatch?: number | null;
    totalInBatch?: number | null;
    currentItem?: string | null;
    lastActivityAt?: string | null;
    logTail: string[];
  };
  gates: {
    screenLocked: boolean;
    caffeinateActive: boolean;
    opencliDaemonActive: boolean;
    batchLockHeld: boolean;
    queuePaused: boolean;
    pauseReason?: string | null;
    diskFreeGib: number;
    diskUsedPct: number;
    load1: number;
  };
  ledgerEntries: AutoCastLedgerEntry[];
  metrics?: {
    capturedAt?: string | null;
    refreshedAt?: string | null;
    accountNotesTotal: number;
    ledgerMatchedNotes: number;
    totalViews: number;
    totalLikes: number;
    totalCollects: number;
    totalComments: number;
    totalShares: number;
    totalRiseFans: number;
    seriesMetrics: AutoCastSeriesTrafficItem[];
    topEpisodes: AutoCastTopEpisodeTrafficItem[];
  } | null;
}

export interface AutoCastStoredPublishSnapshot extends AutoCastPublishPayload {
  receivedAt: string;
}

export interface AutoCastReconciledEpisode {
  episodeId: string;
  episodeKey?: string;
  number: number;
  title: string;
  episodeDir: string;
  stage: AutoCastEpisodeStage;
  pendingAction?: string | null;
  isHeld?: boolean;
  holdIds?: string[];
  langRoute?: string | null;
  localStyleId: AutoCastStyleId;
  liveStyleId: AutoCastStyleId | null;
  tier: string;
  noteId: string | null;
  localVideoSha12: string | null;
  liveVideoSha12: string | null;
  shaAligned: boolean;
  durationSeconds?: number | null;
  shotCount?: number | null;
  qaScore50: number | null;
}

export interface AutoCastReconciledSeries {
  seriesId: string;
  displayName: string;
  accountId?: string;
  accountName?: string;
  accountNameEn?: string;
  targetPlatform?: string;
  channelId?: string;
  engineId?: string;
  mediaKind?: AutoCastMediaKind;
  topicId?: string;
  topicDomainId?: string;
  topicDomainLabel?: string;
  topicDomainLabelEn?: string;
  vaultBytes?: number;
  styleId: AutoCastStyleId;
  editionLabel?: string | null;
  editionLabelEn?: string | null;
  firstPublishedAt?: string | null;
  scheduledPremiereDate?: string | null;
  plannedCount: number;
  sealedCount: number;
  liveVerifiedCount: number;
  liveOutdatedCount: number;
  stagedPendingCount: number;
  heldCount?: number;
  localOnlyCount: number;
  papercutLiveCount: number;
  graduated: boolean;
  views: number;
  collects: number;
  likes: number;
  riseFans: number;
  episodes: AutoCastReconciledEpisode[];
}

export interface AutoCastUpgradeCandidate {
  seriesId: string;
  displayName: string;
  accountId?: string;
  topicDomainId?: string;
  topicDomainLabel?: string;
  topicDomainLabelEn?: string;
  currentStyleId: AutoCastStyleId;
  episodeCount: number;
  outdatedOrCollageCount: number;
  views: number;
  collects: number;
  likes: number;
  riseFans: number;
  priorityScore: number;
  recommendation: string;
}

export interface AutoCastAccountSummary {
  accountId: string;
  displayName: string;
  displayNameEn?: string;
  status: "active" | "planning" | "paused" | (string & {});
  statusLabel?: string;
  statusLabelEn?: string;
  workshopId?: string;
  workshopName?: string;
  workshopNameEn?: string;
  publishStationId?: string;
  publishStationName?: string;
  publishStationNameEn?: string;
  bindings?: AutoCastAccountBindings;
  attributes?: AutoCastConfigAttribute[];
  primaryPlatform: string;
  secondaryPlatforms: string[];
  audienceLabel?: string;
  audienceLabelEn?: string;
  engines: string[];
  mediaKinds: AutoCastMediaKind[];
  channels?: AutoCastMatrixChannelConfig[];
  topicDomainCount: number;
  topicCount: number;
  deliveredSeriesCount: number;
  planningSeriesCount: number;
  plannedEpisodes: number;
  sealedEpisodes: number;
  graduatedSeriesCount: number;
  liveVerifiedEpisodes: number;
  liveOutdatedEpisodes: number;
  stagedPendingEpisodes: number;
  localOnlyEpisodes: number;
  accountInventoryTotal: number;
  vaultGib: number;
  runnerState: "idle" | "running" | "stalled" | "paused";
  batchLabel?: string | null;
  totalViews: number;
  totalCollects: number;
  totalLikes: number;
  totalComments: number;
  totalShares: number;
  totalRiseFans: number;
  saveRatePct: number;
  byPlatform?: Record<
    string,
    {
      totalViews: number;
      totalCollects: number;
      totalLikes: number;
      totalComments: number;
      totalShares: number;
      totalRiseFans: number;
      accountInventoryTotal: number;
      follower?: number;
      refreshedAt?: string | null;
    }
  >;
}

export interface AutoCastTopicDomainSummary {
  domainId: string;
  label: string;
  labelEn?: string;
  accountIds: string[];
  engines: string[];
  mediaKinds: AutoCastMediaKind[];
  topicCount: number;
  deliveredSeriesCount: number;
  planningSeriesCount: number;
  plannedEpisodes: number;
  sealedEpisodes: number;
  planningEpisodes: number;
  graduatedSeriesCount: number;
  liveVerifiedEpisodes: number;
  stagedPendingEpisodes: number;
  localOnlyEpisodes: number;
  liveOutdatedEpisodes: number;
  vaultGib: number;
  views: number;
  collects: number;
  likes: number;
  riseFans: number;
  saveRatePct: number;
  topSeriesName: string | null;
  topSeriesViews: number;
}

export interface AutoCastMatrixView {
  matrixId: string;
  registeredEngines: string[];
  dashboardContract?: AutoCastDashboardContract | null;
  vault: AutoCastMatrixVaultInfo | null;
  workshops?: AutoCastWorkshopInfo[];
  publishStations?: AutoCastPublishStationInfo[];
  accounts: AutoCastAccountSummary[];
  topicDomains: AutoCastTopicDomainSummary[];
  totalTopicCount: number;
}

export interface AutoCastHistoryDay {
  dayUtc: string;
  sealedEpisodes: number;
  liveTotalEpisodes: number;
  liveAlignedEpisodes: number;
  papercutLiveEpisodes: number;
  totalViews: number;
  totalCollects: number;
  totalRiseFans: number;
}

export interface AutoCastDeadmanFenceNotifiedEntry {
  alertedAt: string;
  signature: string;
}

export interface AutoCastDeadmanEvent {
  at: string;
  kind: "job_stalled" | "ledger_redline" | "version_fence_lagging" | "recovered" | "test";
  status: "sent" | "partial" | "failed" | "skipped";
  summary: string;
  detail: string;
}

export interface AutoCastDeadmanState {
  status: "idle" | "ok" | "alerting";
  reason: string | null;
  alertSince: string | null;
  lastAlertAt: string | null;
  lastRecoveryAt: string | null;
  fenceLaggingSince?: Record<string, string>;
  fenceNotifiedNodes?: Record<string, AutoCastDeadmanFenceNotifiedEntry>;
  recentEvents: AutoCastDeadmanEvent[];
}

export type AutoCastLiveFloorCategory = "remake" | "new_prod" | "in_place_update" | "new_publish";

export interface AutoCastLiveFloorGuardian {
  online: boolean;
  vaultMounted: boolean;
  uptimeSeconds: number;
  managedPoolsTotal: number;
  poolsRunning: number;
  poolsCompleted: number;
  totalAutoHeals: number;
  reapedOrphanLeases?: number;
  lastHealSummary?: string | null;
  lastHealSummaryEn?: string | null;
}

export interface AutoCastLiveFloorSlotItem {
  slotLabel: string;
  slotLabelEn?: string;
  busy: boolean;
  accountLabel?: string | null;
  accountLabelEn?: string | null;
  episodeTitle: string;
  episodeTitleEn?: string;
  actionLabel: string;
  actionLabelEn?: string;
  startedAt?: string | null;
  elapsedSec?: number | null;
}

export interface AutoCastLiveFloorWorkloads {
  remake: {
    total: number;
    completed: number;
    inFlight: number;
    remaining: number;
    quarantined?: number;
    quarantineAutoHealing?: boolean;
    etaIso?: string | null;
    etaLabel: string;
    etaLabelEn?: string;
    reason: string;
    reasonEn?: string;
    subItems?: string[];
    subItemsEn?: string[];
  };
  newProd: {
    total: number;
    completed: number;
    inFlight: number;
    remaining: number;
    etaLabel: string;
    etaLabelEn?: string;
    note: string;
    noteEn?: string;
    subItems?: string[];
    subItemsEn?: string[];
    breakdown?: {
      aligned: number;
      syncing: number;
      premiereQueued: number;
      vaultPending: number;
      blocked: number;
      livePublished: number;
    };
  };
  inPlaceUpdate: {
    total: number;
    completed: number;
    readyOnVault: number;
    inFlight: number;
    remaining: number;
    etaLabel: string;
    etaLabelEn?: string;
    note: string;
    noteEn?: string;
    subItems?: string[];
    subItemsEn?: string[];
  };
  newPublish: {
    totalQueued: number;
    dailyQuotaPerAccount: number;
    activeAccounts: number;
    todayDate?: string | null;
    todayPublished?: number | null;
    todayRemaining?: number | null;
    quotaFull?: boolean;
    allQuotasFull?: boolean;
    combinedTodayPublished?: number | null;
    combinedDailyQuota?: number | null;
    combinedTodayRemaining?: number | null;
    accountsToday?: Record<
      string,
      {
        todayPublished: number;
        dailyQuota: number;
        remainingToday: number;
        quotaFull: boolean;
      }
    >;
    nextWindowIso?: string | null;
    headOfLineTitle?: string | null;
    headOfLineTitleEn?: string | null;
    nextWindowLabel: string;
    nextWindowLabelEn?: string;
    subItems?: string[];
    subItemsEn?: string[];
  };
}

export interface AutoCastLiveFloorStage {
  id: string;
  index: number;
  phase?: "preprod" | "production" | (string & {});
  name: string;
  nameEn?: string;
  activeCount: number;
  queuedCount?: number;
  queuedBreakdown?: Array<{ key: string; label: string; labelEn?: string; count: number }>;
  avgDurationSec?: number | null;
  liveSyncing?: boolean;
  ratePerHour?: number | null;
  etaLabel?: string | null;
  etaLabelEn?: string | null;
  progressPct?: number | null;
  lastActivityLabel?: string | null;
  lastActivityLabelEn?: string | null;
  syncProgressLabel?: string | null;
  syncProgressLabelEn?: string | null;
  completedToday: number;
  completedWindowLabel?: string | null;
  completedWindowLabelEn?: string | null;
  capacitySlots: number;
  bottleneck?: boolean;
  bottleneckKind?: "capacity" | "slow" | "error" | null;
  bottleneckLabel?: string | null;
  bottleneckLabelEn?: string | null;
  detail: string;
  detailEn?: string;
  sampleEpisodes?: string[];
  sampleEpisodesEn?: string[];
}

export interface AutoCastLiveFloorNodeAccountRuntime {
  accountId: string;
  displayName: string;
  displayNameEn: string;
  stateKind: "running" | "cooldown" | "warmup" | "idle";
  stateLabel: string;
  stateLabelEn: string;
  currentItem?: string | null;
  sessionVerified?: number;
  loggedIn?: boolean;
}

export interface AutoCastLiveFloorNode {
  nodeId: string;
  title: string;
  titleEn?: string;
  role: string;
  roleEn?: string;
  chipLabel: string;
  online: boolean;
  state: HealthState;
  busySlots: number;
  totalSlots: number;
  voiceBusy?: number | null;
  voiceTotal?: number | null;
  cpuLoad1?: number | null;
  cpuCores?: number | null;
  memUsedGib?: number | null;
  memTotalGib?: number | null;
  gpuName?: string | null;
  gpuUtilPct?: number | null;
  vramUsedMib?: number | null;
  vramTotalMib?: number | null;
  tempC?: number | null;
  powerW?: number | null;
  activeTaskSummary: string;
  activeTaskSummaryEn?: string;
  slotLabels: string[];
  slotItems?: AutoCastLiveFloorSlotItem[];
  accountsRuntime?: AutoCastLiveFloorNodeAccountRuntime[];
  subEngines?: Record<string, string>;
  stagePlugins?: Record<string, string>;
  subprocessMode?: boolean | null;
  hotReloadProtocol?: string | null;
  runtimeManifestSha?: string | null;
  renderManifestSha?: string | null;
  paperTheatreSha?: string | null;
  versionFenceState?: "aligned" | "lagging" | null;
  laggingSubEngines?: string[];
}

export interface AutoCastLiveFloorWorkerPool {
  poolId: string;
  label: string;
  labelEn?: string;
  nodeId: string;
  machineLabel?: string;
  machineLabelEn?: string;
  category: AutoCastLiveFloorCategory;
  state: "running" | "completed" | "standby" | "queued" | "cooldown" | "backoff" | "waiting_vault" | "offline" | (string & {});
  workers: number;
  completedCount: number;
  totalCount: number;
  restartCount: number;
  currentItem?: string | null;
  currentStageId: string;
  heartbeatAgeSec?: number | null;
  detail: string;
  detailEn?: string;
}

export interface AutoCastLiveFloorEpisode {
  key: string;
  episodeKey?: string;
  isHeld?: boolean;
  accountId: string;
  accountLabel: string;
  accountLabelEn?: string;
  seriesTitle: string;
  seriesTitleEn?: string;
  episodeNumber?: number | null;
  episodeTitle: string;
  episodeTitleEn?: string;
  category: AutoCastLiveFloorCategory;
  nodeId: string;
  machineLabel?: string;
  machineLabelEn?: string;
  stageIndex: number;
  stageId: string;
  stepLabel?: string;
  stepLabelEn?: string;
  status: "running" | "sealed" | "queued" | "attention" | (string & {});
  startedAt?: string | null;
  qaScore50?: number | null;
  motionL1?: number | null;
  shotCount?: number | null;
  f0Hz?: number | null;
  lufs?: number | null;
  videoSha12?: string | null;
  noteId?: string | null;
  heartbeatAgeSec?: number | null;
  detail: string;
  detailEn?: string;
}

export interface AutoCastLiveFloorPremiereDay {
  dayKey: string;
  isoDate: string;
  dayOffset: number;
  dateLabel: string;
  dateLabelEn?: string;
  accountId: string;
  platform?: string;
  accountLabel: string;
  accountLabelEn?: string;
  episodeCount: number;
  cumulativeAfter: number;
  accountTotalQueued: number;
  seriesSummary: string;
  seriesSummaryEn?: string;
  firstEpisodeTitle: string;
  firstEpisodeTitleEn?: string;
  lastEpisodeTitle: string;
  lastEpisodeTitleEn?: string;
  seriesBreakdown?: string[];
  seriesBreakdownEn?: string[];
}

export interface AutoCastLiveFloorInPlaceWave {
  waveId: string;
  order: number;
  accountId?: string;
  platform?: string;
  accountLabel: string;
  accountLabelEn?: string;
  mediaLabel: string;
  mediaLabelEn?: string;
  waveTitle: string;
  waveTitleEn?: string;
  seriesSummary: string;
  seriesSummaryEn?: string;
  total: number;
  completed: number;
  readyOnVault: number;
  remaining: number;
  status: string;
  statusLabel: string;
  statusLabelEn?: string;
  machineLabel: string;
  machineLabelEn?: string;
  etaLabel: string;
  etaLabelEn?: string;
}

export interface AutoCastLiveFloorAlert {
  id: string;
  level: "critical" | "warn" | "perf" | "milestone" | "ok" | (string & {});
  title: string;
  titleEn?: string;
  detail: string;
  detailEn?: string;
  problemType?: string;
  failureDomain?: string;
  autoRepairTier?: string;
  chips?: string[];
  chipsEn?: string[];
  actionHint?: string;
  actionHintEn?: string;
  rawDiagnostic?: string | null;
  timestamp?: string;
}

export interface AutoCastV3PublishHold {
  hold_id: string;
  title: string;
  reason: string;
  state: "active" | "canary" | (string & {});
  scope?: Record<string, unknown>;
  pause_production: boolean;
  matched_episode_count?: number;
  matched_live_pending_count?: number;
  canary_limit?: number;
  canary_episode_keys?: string[];
  auto_created_by?: string | null;
  created_at?: string;
  updated_at?: string;
  released_at?: string | null;
}

export interface AutoCastV3PremiereBuckets {
  total: number;
  auto_scheduled: number;
  cooldown_frozen: number;
  awaiting_owner: number;
  held: number;
  platform_standby?: number;
}

export interface AutoCastV3ConservationCheck {
  total_active: number;
  aligned_count: number;
  asset_ready_count?: number;
  vault_pending_count: number;
  live_pending_count: number;
  held_live_pending_count?: number;
  quarantined_count: number;
  blocked_compliance_count: number;
  sum_partitions: number;
  zero_duplicate_active_leases: boolean;
  ok: boolean;
}

export interface AutoCastV3PlatformBreakdown {
  total_active: number;
  aligned_count: number;
  asset_ready_count?: number;
  vault_pending_count: number;
  live_pending_count: number;
  publish_new_count?: number;
  swap_count?: number;
  swap_video_count?: number;
  swap_cover_count?: number;
  swap_copy_count?: number;
  swap_carousel_count?: number;
  republish_deleted_count?: number;
  quarantined_count?: number;
  blocked_compliance_count?: number;
  blocked_edit_cap_review_count?: number;
  blocked_takedown_review_count?: number;
  today_new_publish_count?: number;
  premiere_buckets?: AutoCastV3PremiereBuckets;
}

export interface AutoCastV3AccountBreakdown {
  account_id: string;
  display_name?: string;
  display_name_en?: string;
  series_count?: number;
  vault_ready_count?: number;
  warmup_daily_cap?: number | null;
  total_active: number;
  total_planned?: number;
  total_retired?: number;
  live_published_count?: number;
  unpublished_build_pending_count?: number;
  aligned_count: number;
  asset_ready_count?: number;
  vault_pending_count: number;
  live_pending_count: number;
  held_live_pending_count?: number;
  quarantined_count: number;
  blocked_compliance_count: number;
  conservation_ok: boolean;
  by_platform?: Record<string, AutoCastV3PlatformBreakdown>;
  action_breakdown: Record<string, number>;
  premiere_buckets?: AutoCastV3PremiereBuckets;
}

export interface AutoCastV3Health {
  state: "operational" | "degraded" | "outage" | (string & {});
  headline: string;
  headline_en?: string;
  subheadline: string;
  subheadline_en?: string;
  reasons?: string[];
}

export interface AutoCastV3Alert {
  code: string;
  level: "critical" | "warn" | "info" | (string & {});
  title: string;
  title_en?: string;
  detail: string;
  detail_en?: string;
  problem_type?: string;
  failure_domain?: string;
  auto_repair_tier?: string;
  chips?: string[];
  chips_en?: string[];
  action_hint?: string;
  action_hint_en?: string;
  raw_diagnostic?: string | null;
}

export interface AutoCastV3Activity {
  last_committed_at?: string | null;
  last_published_ack_at?: string | null;
  publisher_online?: boolean;
  publisher_last_seen_at?: string | null;
  publisher_node_count?: number;
}

export interface AutoCastV3VaultInfo {
  vault_id?: string;
  vault_mounted?: boolean;
  total_vault_gib?: number;
  total_tib?: number | null;
  free_tib?: number | null;
}

export interface AutoCastV3RecentEvent {
  event_id: number;
  episode_key: string;
  account_id: string;
  series_id: string;
  series_display_name?: string;
  title?: string;
  action_kind: string;
  event_type: string;
  worker_node?: string | null;
  duration_ms?: number | null;
  qa_score?: number | null;
  note_id?: string | null;
  live_state?: string | null;
  cover_fresh?: boolean | null;
  next_action?: string | null;
  created_at: string;
}

export interface AutoCastV3Bottleneck {
  code: string;
  kind?: "performance" | "error" | "capacity" | (string & {});
  stage?: string;
  stage_label?: string;
  stage_label_en?: string;
  level: "critical" | "warn" | "info" | (string & {});
  title: string;
  title_en?: string;
  detail: string;
  detail_en?: string;
  metric_value?: number | null;
  avg_rtf?: number | null;
  pending_count?: number;
  problem_type?: string;
  failure_domain?: string;
  auto_repair_tier?: string;
  chips?: string[];
  chips_en?: string[];
  action_hint?: string;
  action_hint_en?: string;
  raw_diagnostic?: string | null;
}

export interface AutoCastV3Schedules {
  in_place?: Array<{
    wave_id: string;
    account_id: string;
    platform?: string;
    account_label: string;
    account_label_en?: string;
    wave_title: string;
    wave_title_en?: string;
    total: number;
    completed: number;
    ready_on_vault: number;
    remaining: number;
    status: string;
    eta_label: string;
    eta_label_en?: string;
  }>;
  premiere?: Array<{
    day_key: string;
    iso_date: string;
    day_offset: number;
    account_id: string;
    platform?: string;
    account_label: string;
    account_label_en?: string;
    episode_count: number;
    cumulative_after: number;
    account_total_queued: number;
    series_summary: string;
    series_summary_en?: string;
    series_breakdown?: string[];
    first_episode_title: string;
    last_episode_title: string;
  }>;
}

export interface AutoCastV3OverviewSeriesItem {
  account_id: string;
  series_id: string;
  target_platform?: string;
  display_name: string;
  edition_label?: string | null;
  edition_label_en?: string | null;
  first_published_at?: string | null;
  scheduled_premiere_date?: string | null;
  style_id?: string;
  engine_id?: string;
  media_kind?: AutoCastMediaKind;
  topic_domain_id?: string;
  topic_domain_label?: string;
  topic_domain_label_en?: string;
  planned_count: number;
  sealed_count: number;
  live_verified_count: number;
  live_outdated_count: number;
  staged_pending_count: number;
  held_count?: number;
  local_only_count: number;
  views?: number;
  collects?: number;
  likes?: number;
  rise_fans?: number;
  episodes?: Array<{
    id: string;
    ek?: string;
    n: number;
    t: string;
    st: string;
    act?: string;
    held?: boolean;
    holds?: string[];
    lr?: string;
    sty?: string;
    nid?: string;
    qa?: number;
    dur?: number;
    sha?: string;
  }>;
}

export interface AutoCastV3AccountMeta {
  account_id: string;
  display_name?: string;
  display_name_en?: string;
  status?: string;
  status_label?: string | null;
  status_label_en?: string | null;
  workshop_id?: string | null;
  publish_station_id?: string | null;
  audience_label?: string | null;
  audience_label_en?: string | null;
  daily_publish_quota_guard?: number | null;
  warmup_policy?: Record<string, unknown> | null;
  cooldown_policy?: {
    enabled?: boolean;
    reason?: string;
    write_hold_until?: string | null;
    action_holds?: Record<string, string>;
    daily_edit_quota_guard?: number | null;
    min_edit_interval_sec?: number | null;
    edit_quota_effective_after?: string | null;
    max_same_series_per_day?: number | null;
    min_distinct_series_gap?: number | null;
    twin_series_cooldown_days?: number | null;
    auto_freeze_median_views_24h?: number | null;
    auto_freeze_exposure_wow_pct?: number | null;
  } | null;
  attributes?: AutoCastConfigAttribute[];
  primary_platform?: string;
  secondary_platforms?: string[];
  vault_gib?: number;
  metrics?: {
    total_views?: number;
    total_collects?: number;
    total_likes?: number;
    total_comments?: number;
    total_shares?: number;
    total_rise_fans?: number;
    account_inventory_total?: number;
    refreshed_at?: string | null;
    by_platform?: Record<
      string,
      {
        total_views?: number;
        total_collects?: number;
        total_likes?: number;
        total_comments?: number;
        total_shares?: number;
        total_rise_fans?: number;
        follower?: number;
        account_inventory_total?: number;
        refreshed_at?: string | null;
      }
    >;
  } | null;
}

export interface AutoCastV3Overview {
  matrix_meta?: {
    matrix_id?: string;
    registered_engines?: string[];
    dashboard_contract?: {
      panel_title?: string;
      panel_title_en?: string;
      item_unit?: string;
      item_unit_en?: string;
      series_unit?: string;
      series_unit_en?: string;
      open_attributes?: boolean;
    } | null;
    workshops?: Array<{
      workshop_id: string;
      name: string;
      name_en?: string;
      capability_summary?: string;
      capability_summary_en?: string;
      studios?: string[];
      engines?: string[];
      node_slot?: string | null;
      status?: string;
      attributes?: AutoCastConfigAttribute[];
    }>;
    publish_stations?: Array<{
      station_id: string;
      name: string;
      name_en?: string;
      role?: string;
      capability_summary?: string;
      capability_summary_en?: string;
      node_slot?: string | null;
      attributes?: AutoCastConfigAttribute[];
    }>;
  };
  accounts_meta?: Record<string, AutoCastV3AccountMeta>;
  series?: AutoCastV3OverviewSeriesItem[];
  top_episodes?: Array<{
    account_id: string;
    platform?: string;
    note_id?: string | null;
    series_display_name: string;
    title: string;
    views: number;
    collects: number;
    likes: number;
    rise_fans: number;
    avg_view_time_sec?: number | null;
  }>;
  metrics_refreshed_at?: string | null;
}

export interface AutoCastV3Lanes {
  workshop?: {
    online: boolean;
    activeNodes: number;
    totalNodes: number;
    busyRenderSlots: number;
    totalRenderSlots: number;
    busyVoiceSlots: number;
    totalVoiceSlots: number;
    qaAvg?: number | null;
    hostDiskFreeGib?: number | null;
    hostDiskUsedPct?: number | null;
    latestSummary: string;
    latestSummaryEn: string;
  };
  publisher?: {
    online: boolean;
    state: "idle" | "running" | "stalled" | "paused";
    activeTasksCount: number;
    outboxPending: number;
    publishedLastHour: number;
    currentItem?: string | null;
    batchLabel?: string | null;
    diskFreeGib?: number | null;
    diskUsedPct?: number | null;
    recentSummaries: string[];
  };
}

export interface AutoCastV3PreprodStageMetrics {
  active_count?: number;
  queued_count?: number;
  blocked_count?: number;
  ready_tasks_count?: number;
  briefs_count?: number;
  evidence_count?: number;
  series_covered?: number;
  narration_files?: number;
  storyboard_blueprints?: number;
  episodes_ready?: number;
  compliance_blocked?: number;
  curated_assets_total?: number;
  paired_reveal_sets?: number;
  visual_bibles?: number;
  summary?: string;
  summary_en?: string;
}

export interface AutoCastV3PreprodTask {
  task_key: string;
  account_id: string;
  account_display_name?: string;
  account_display_name_en?: string;
  series_id: string;
  series_display_name?: string;
  stage: "research" | "script" | "assets" | (string & {});
  state: "planned" | "in_progress" | "ready" | "blocked" | (string & {});
  completed_units: number;
  total_units: number;
  unit_label?: string;
  artifact_summary?: string;
  artifact_summary_en?: string;
  owner_label?: string | null;
  updated_at?: string;
}

export interface AutoCastV3PreprodSnapshot {
  research?: AutoCastV3PreprodStageMetrics;
  script?: AutoCastV3PreprodStageMetrics;
  assets?: AutoCastV3PreprodStageMetrics;
  tasks?: AutoCastV3PreprodTask[];
}

export interface AutoCastV3StagePluginSummary {
  pluginId: string;
  labelZh?: string;
  labelEn?: string;
  latestSemver: string;
  requiredFloorSemver?: string;
  episodeCount: number;
  readyCount: number;
  laggingCount: number;
  dominantSemver?: string;
  bySemver: Record<string, number>;
}

export interface AutoCastV3SubEngineSummary {
  engineId: string;
  axisKey?: string;
  labelZh?: string;
  labelEn?: string;
  latestSemver: string;
  latestSemverLabel?: string;
  requiredFloorSemver?: string;
  upgradeCostAction?: string;
  totalCount: number;
  readyCount: number;
  laggingCount: number;
  readyPct: number;
  atLatestCount?: number;
  dominantSemver?: string;
  minSemver?: string;
  maxSemver?: string;
  bySemver: Record<string, number>;
  stagePluginsOrder?: string[];
  stagePlugins?: Record<string, AutoCastV3StagePluginSummary>;
}

export interface AutoCastV3SurgicalActionMeta {
  actionId: string;
  labelZh?: string;
  labelEn?: string;
  zeroTts?: boolean;
}

export interface AutoCastV3AccountEditionTelemetry {
  displayName?: string;
  engineId?: string;
  targetEdition: string;
  targetEditionCode?: string;
  headTargetEdition: string;
  headTargetEditionCode?: string;
  targetTitleZh?: string;
  totalAnimations: number;
  vaultAtTargetCount: number;
  vaultBelowTargetCount: number;
  vaultAtTargetPct: number;
  vaultAtHeadCount: number;
  vaultBelowHeadCount: number;
  vaultAtHeadPct?: number;
  vaultByEdition: Record<string, number>;
  livePublishedTotal?: number;
  liveByEdition?: Record<string, number>;
  liveSyncCounts?: Record<string, number>;
  upgradePlanCounts?: Record<string, number>;
  subEngineUpgradePlanCounts?: Record<string, number>;
  axisGapCounts?: Record<string, number>;
  subEngineGapCounts?: Record<string, number>;
  subEngines?: Record<string, AutoCastV3SubEngineSummary>;
}

export interface AutoCastV3EditionTelemetry {
  schema: "opl.production_edition_telemetry.v1" | (string & {});
  generatedAt: string;
  targetEdition?: string;
  targetEditionCode?: string;
  headTargetEdition?: string;
  headTargetEditionCode?: string;
  totalAnimations: number;
  vaultAtTargetCount: number;
  vaultBelowTargetCount: number;
  vaultAtTargetPct?: number;
  vaultAtHeadCount: number;
  vaultBelowHeadCount: number;
  vaultAtHeadPct?: number;
  vaultByEdition?: Record<string, number>;
  livePublishedTotal?: number;
  liveAlignedCount?: number;
  liveByEdition?: Record<string, number>;
  liveSyncCounts?: Record<string, number>;
  upgradePlanCounts?: Record<string, number>;
  subEngineUpgradePlanCounts?: Record<string, number>;
  subEngineGapCounts?: Record<string, number>;
  subEnginesOrder?: string[];
  surgicalActionsOrder?: string[];
  surgicalActionsCatalog?: Record<string, AutoCastV3SurgicalActionMeta>;
  subEngines?: Record<string, AutoCastV3SubEngineSummary>;
  accounts: Record<string, AutoCastV3AccountEditionTelemetry>;
}

export interface AutoCastV3QuarantineRepairEvent {
  at: string;
  episode_key: string;
  account_id?: string;
  account_display_name?: string;
  account_display_name_en?: string;
  series_id?: string;
  series_display_name?: string;
  item_id?: string;
  title?: string;
  stage: string;
  retry_stage?: string;
  category?: string;
  tier: "L0_control_plane" | "L1_deterministic" | "L2_gemini_agent" | (string & {});
  status: "repaired" | "failed_retry_later" | "exhausted" | (string & {});
  ok: boolean;
  attempts?: number;
  changed_files?: string[];
  summary?: string;
  summary_en?: string;
  repair_profile?: string;
  agent_cli?: string;
  agent_model?: string;
  agent_effort?: string;
  still_quarantined?: boolean;
}

export interface AutoCastV3QuarantineRepair {
  enabled: boolean;
  status: "standby" | "running" | "queued" | "alert" | "disabled" | (string & {});
  in_flight: boolean;
  last_poll_at?: string | null;
  last_repair_at?: string | null;
  quarantined_active: number;
  queued_count: number;
  cooldown_retry_count: number;
  exhausted_count: number;
  repaired_total: number;
  repaired_l0_total?: number;
  repaired_l1_total: number;
  repaired_l2_total: number;
  failed_total: number;
  system_fault_count?: number;
  repairable_quarantine_count?: number;
  max_attempts_per_digest?: number;
  cooldown_sec?: number;
  recent_events: AutoCastV3QuarantineRepairEvent[];
}

export interface AutoCastV3ViewModelStageSummary {
  queued: number;
  active: number;
  completed_window: number;
  capacity: number;
  bottleneck: boolean;
  bottleneck_kind: "error" | "capacity" | "slow" | null;
  avg_duration_sec?: number | null;
  avg_rtf?: number | null;
}

export interface AutoCastV3ViewModelAccountPool {
  vault_state: "running" | "cooldown" | "queued" | "backoff" | "completed";
  vault_workers: number;
  vault_completed: number;
  vault_total: number;
  vault_stage_id: string;
  swap_state?: "running" | "standby" | "offline";
  swap_workers?: number;
  swap_completed?: number;
  swap_total?: number;
  swap_remaining?: number;
}

export interface AutoCastV3ViewModelFleetSummary {
  online_compute_nodes: number;
  total_compute_nodes: number;
  busy_render_slots: number;
  total_render_slots: number;
  busy_voice_slots: number;
  total_voice_slots: number;
  publisher_online: boolean;
  active_work_count: number;
}

export interface AutoCastV3ViewModel {
  version: number;
  overall_state?: "operational" | "degraded" | "outage" | (string & {});
  runner_state?: "idle" | "running" | "stalled" | "paused" | "degraded" | (string & {});
  headline?: string;
  headline_en?: string;
  subheadline?: string;
  subheadline_en?: string;
  health_reasons?: string[];
  suppress_auto_healing_quarantine_alert?: boolean;
  maintenance_pause_active?: boolean;
  held_live_pending_count?: number;
  active_holds_count?: number;
  action_totals?: Record<string, number>;
  conservation?: {
    total_active: number;
    aligned: number;
    asset_ready?: number;
    vault_pending: number;
    live_pending: number;
    held_live_pending?: number;
    quarantined: number;
    blocked_compliance: number;
    sum_partitions?: number;
    sealed_ready?: number;
    live_published?: number;
    blocked_total?: number;
    quarantine_auto_healing?: boolean;
    ok: boolean;
  };
  stage_summary?: Record<string, AutoCastV3ViewModelStageSummary>;
  account_pools?: Record<string, AutoCastV3ViewModelAccountPool>;
  fleet_summary?: AutoCastV3ViewModelFleetSummary;
}

export interface AutoCastV3DashboardSnapshot {
  schema: "opl.autocast.dashboard_snapshot.v3" | (string & {});
  schema_version: string;
  generated_at: string;
  window_min: number;
  invariants_ok: boolean;
  held_live_pending_count?: number;
  active_holds?: AutoCastV3PublishHold[];
  view_model?: AutoCastV3ViewModel;
  quarantine_repair?: AutoCastV3QuarantineRepair | null;
  health?: AutoCastV3Health;
  alerts?: AutoCastV3Alert[];
  activity?: AutoCastV3Activity;
  vault?: AutoCastV3VaultInfo;
  recent_events?: AutoCastV3RecentEvent[];
  recent_sealed?: AutoCastV3RecentEvent[];
  bottlenecks?: AutoCastV3Bottleneck[];
  schedules?: AutoCastV3Schedules;
  preprod?: AutoCastV3PreprodSnapshot;
  overview?: AutoCastV3Overview;
  edition_telemetry?: AutoCastV3EditionTelemetry | null;
  conservation_check: AutoCastV3ConservationCheck;
  by_platform?: Record<string, AutoCastV3PlatformBreakdown>;
  premiere_buckets?: AutoCastV3PremiereBuckets;
  queue_depth: {
    vault_pending: number;
    paused_vault_pending?: number;
    runnable_vault_pending?: number;
    asset_ready_count?: number;
    asset_ready?: number;
    live_pending: number;
    held_live_pending_count?: number;
    unblocked_live_pending?: number;
    active_leases: number;
    quarantined: number;
  };
  worker_health?: Array<{
    worker_node: string;
    action_kind: string;
    consecutive_failures?: number;
    total_failures?: number;
    total_commits?: number;
    cooldown_until?: string | null;
    last_error_code?: string | null;
    last_error_detail?: string | null;
    last_episode_key?: string | null;
    updated_at?: string | null;
  }>;
  accounts: Record<string, AutoCastV3AccountBreakdown>;
  active_leases?: Array<Record<string, unknown>>;
  throughput: {
    window_min: number;
    committed_stages: number;
    published_acks: number;
    ep_per_hour: number;
    sealed_ep_per_hour?: number | null;
    stages_per_hour?: number | null;
    active_burst_min?: number | null;
    by_action: Record<
      string,
      {
        committed?: number;
        failed?: number;
        published_ack?: number;
        avg_duration_ms?: number | null;
        avg_media_duration_ms?: number | null;
        avg_rtf?: number | null;
        sampled_count?: number;
      }
    >;
    live_publish?: {
      real_acks_15m?: number;
      real_acks_60m?: number;
      burst_acks_60m?: number;
      rate_per_hour?: number | null;
      median_sec_per_item?: number | null;
      is_actively_syncing?: boolean;
      last_ack_at?: string | null;
      last_ack_age_sec?: number | null;
      last_ack_title?: string | null;
      last_ack_account_id?: string | null;
      last_ack_account_label?: string | null;
      last_ack_action_kind?: string | null;
      last_ack_action_label?: string | null;
      eta_hours?: number | null;
      in_place_pending_count?: number;
      synced_count?: number;
      total_count?: number;
      pending_count?: number;
    };
  };
  quarantined_top: Array<{
    episode_key: string;
    owner_account_id?: string;
    stage: string;
    fail_count: number;
    last_error_code?: string | null;
    updated_at?: string;
  }>;
  nodes: Array<{
    node_id: string;
    role: string;
    capabilities?: string[];
    slots?: Record<string, unknown>;
    runtime_manifest_sha256?: string | null;
    gpu_temp_c?: number | null;
    mem_used_gib?: number | null;
    status: string;
    last_seen_at?: string;
  }>;
  warmup_status?: Record<
    string,
    {
      target_unlock_date?: string;
      cooldown_publish_until?: string | null;
      effective_unlock_date?: string | null;
      unlock_state?: "unlocked" | "cooldown_frozen" | "warmup_locked" | (string & {});
      daily_cap?: number;
      total_reserve: number;
      vault_sealed_ready: number;
      ready_for_d3_unlock?: boolean;
    }
  >;
}

export interface AutoCastLiveFloorPayload {
  schema?: string;
  collectorHost: string;
  collectedAt: string;
  localSsePort?: number;
  activeWorkCount: number;
  guardian: AutoCastLiveFloorGuardian;
  workloads: AutoCastLiveFloorWorkloads;
  stages: AutoCastLiveFloorStage[];
  nodes: AutoCastLiveFloorNode[];
  workerPools: AutoCastLiveFloorWorkerPool[];
  activeEpisodes: AutoCastLiveFloorEpisode[];
  premiereSchedule?: AutoCastLiveFloorPremiereDay[];
  inPlaceSchedule?: AutoCastLiveFloorInPlaceWave[];
  alerts?: AutoCastLiveFloorAlert[];
  preprodTasks?: AutoCastV3PreprodTask[];
  v3Snapshot?: AutoCastV3DashboardSnapshot;
}

export interface AutoCastStoredLiveFloorSnapshot extends AutoCastLiveFloorPayload {
  receivedAt: string;
}

export interface AutoCastView {
  tenantSub?: string;
  ownerEmail: string;
  overallState: HealthState;
  headline: string;
  headlineEn?: string;
  subheadline: string;
  subheadlineEn?: string;
  staleRunningMinutes: number;
  prodSyncMinutes: number | null;
  pubSyncMinutes: number | null;
  liveFloorSyncSeconds?: number | null;
  funnel: {
    totalSeries: number;
    plannedEpisodes: number;
    sealedEpisodes: number;
    liveTotalEpisodes: number;
    prototypeNotesCount?: number;
    liveAlignedEpisodes: number;
    liveOutdatedEpisodes: number;
    stagedPendingPublishEpisodes: number;
    localOnlyEpisodes: number;
    papercutSealedEpisodes: number;
    papercutLiveEpisodes: number;
    graduatedSeriesCount: number;
    planningSeriesCount?: number;
    planningEpisodesCount?: number;
  };
  matrix?: AutoCastMatrixView;
  production: AutoCastStoredProductionSnapshot | null;
  publish: AutoCastStoredPublishSnapshot | null;
  liveFloor?: AutoCastStoredLiveFloorSnapshot | null;
  reconciledSeries: AutoCastReconciledSeries[];
  upgradeCandidates: AutoCastUpgradeCandidate[];
  topEpisodes?: AutoCastTopEpisodeTrafficItem[];
  metricsRefreshedAt?: string | null;
  v3Lanes?: AutoCastV3Lanes;
  history: AutoCastHistoryDay[];
  deadman: AutoCastDeadmanState;
}

export interface HomeInfraNavSummary {
  overallState: HealthState;
  onlineNodes: number;
  totalNodes: number;
  receivedAt: string | null;
  collectorHost?: string | null;
  hasFleetMonitor?: boolean;
  fleetOnlineHosts?: number;
  fleetSleepingHosts?: number;
  fleetTotalHosts?: number;
  fleetState?: HealthState;
  networkOnlineNodes?: number;
  networkTotalNodes?: number;
}

export interface AutoCastNavSummary {
  overallState: HealthState;
  accountCount: number;
  liveTotalEpisodes: number;
  sealedEpisodes: number;
  runnerState: string;
}

export interface PrivateSpacesNavSummary {
  homeInfra?: HomeInfraNavSummary;
  autoCast?: AutoCastNavSummary;
}
