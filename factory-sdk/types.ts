export type FactoryStageId =
  | 'research'
  | 'script'
  | 'assets'
  | 'audio'
  | 'srt'
  | 'video'
  | 'cover'
  | 'publish';

export type StagePhase = 'preprod' | 'production';
export type StageStatus = 'active' | 'idle' | 'busy' | 'error';
export type PresetId = 'live' | 'full_sprint' | 'render_bottleneck' | 'night_idle';
export type ThemeMode = 'day' | 'night';

export interface RawVaultInfo {
  mounted?: boolean;
  total_tib?: number | null;
  free_tib?: number | null;
}

export interface RawAccountRuntimeInfo {
  dispatch_state?: string;
  current_item?: string | null;
  logged_in_verified?: boolean;
  cooldown_state?: string;
  live_edits_verified_in_session?: number;
}

export interface RawNodeSlots {
  publish_profiles?: number;
  publish_busy?: number;
  idle_render_total?: number;
  outbox_pending?: number;
  render_ok?: boolean;
  render_busy?: number;
  render_total?: number;
  render_encoder?: string;
  render_jobs_completed?: number;
  render_frames_total?: number;
  cas_mib?: number;
  tts_ok?: boolean;
  tts_busy?: number;
  tts_total?: number;
  cpu_load1?: number;
  mem_used_gib?: number;
  mem_total_gib?: number;
  gpu_name?: string;
  gpu_util_pct?: number;
  vram_used_mib?: number;
  vram_total_mib?: number;
  tts_device?: string;
  host_disk_free_gib?: number;
  host_disk_used_pct?: number;
  hub_ok?: boolean;
  subprocess_mode?: boolean;
  hot_reload_protocol?: string;
  render_manifest_sha256?: string;
  paper_theatre_sha256?: string;
  sub_engines?: Record<string, string>;
  accounts_runtime?: Record<string, RawAccountRuntimeInfo>;
  vault?: RawVaultInfo;
  [key: string]: unknown;
}

export interface RawNode {
  node_id: string;
  role: string;
  status: string;
  capabilities?: string[];
  slots?: RawNodeSlots;
  gpu_temp_c?: number | null;
  mem_used_gib?: number | null;
}

export interface RawPreprodStage {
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
  style_guides_count?: number;
  visual_research_count?: number;
  visual_bibles?: number;
  summary?: string;
}

export interface RawRecentEvent {
  event_id?: number;
  episode_key?: string;
  account_id?: string;
  series_id?: string;
  title?: string;
  action_kind?: string;
  event_type?: string;
  worker_node?: string | null;
  duration_ms?: number | null;
  created_at?: string;
}

export interface RawAccountBreakdown {
  account_id: string;
  display_name?: string;
  total_active: number;
  aligned_count: number;
  vault_pending_count: number;
  live_pending_count: number;
  quarantined_count?: number;
  blocked_compliance_count?: number;
  warmup_daily_cap?: number | null;
  action_breakdown?: Record<string, number>;
}

export interface RawLivePublish {
  real_acks_15m?: number;
  real_acks_60m?: number;
  burst_acks_60m?: number;
  rate_per_hour?: number | null;
  median_sec_per_item?: number | null;
  is_actively_syncing?: boolean;
  last_ack_at?: string | null;
  last_ack_age_sec?: number | null;
  last_ack_episode_key?: string | null;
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
}

export interface RawBottleneck {
  code: string;
  kind?: 'performance' | 'error' | 'capacity' | string;
  stage?: string;
  stage_label?: string;
  level: 'critical' | 'warn' | 'info' | string;
  title: string;
  detail: string;
  metric_value?: number | null;
}

export interface RawActionThroughput {
  committed?: number;
  failed?: number;
  quarantined?: number;
  published_ack?: number;
  avg_duration_ms?: number | null;
  avg_rtf?: number | null;
  last_failed_at?: string | null;
  recovered_successes?: number;
  unresolved_fail_episodes?: number;
}

export interface RawActiveLease {
  lease_id?: string;
  episode_key?: string;
  account_id?: string;
  action_kind?: string;
  worker_node?: string;
  heartbeat_at?: string;
  expires_at?: string;
}

export interface RawQuarantinedItem {
  episode_key?: string;
  owner_account_id?: string;
  series_id?: string;
  item_id?: string;
  title?: string;
  stage?: string;
  fail_count?: number;
  last_error_code?: string;
  last_error_detail?: string;
}

export interface RawQuarantineRepairSummary {
  enabled?: boolean;
  status?: string;
  in_flight?: boolean;
  quarantined_active?: number;
  queued_count?: number;
  cooldown_retry_count?: number;
  exhausted_count?: number;
  repaired_total?: number;
}

export interface RawDashboardSnapshot {
  generated_at?: string;
  invariants_ok?: boolean;
  quarantined_top?: RawQuarantinedItem[];
  quarantine_repair?: RawQuarantineRepairSummary;
  health?: {
    state?: string;
    headline?: string;
    subheadline?: string;
    reasons?: string[];
  };
  activity?: {
    last_committed_at?: string | null;
    last_published_ack_at?: string | null;
    publisher_online?: boolean;
    publisher_last_seen_at?: string | null;
    publisher_node_count?: number;
  };
  conservation_check: {
    total_active: number;
    aligned_count: number;
    vault_pending_count: number;
    live_pending_count: number;
    quarantined_count: number;
    blocked_compliance_count: number;
    ok?: boolean;
  };
  queue_depth: {
    vault_pending: number;
    live_pending: number;
    active_leases: number;
    quarantined: number;
  };
  preprod?: {
    research?: RawPreprodStage;
    script?: RawPreprodStage;
    assets?: RawPreprodStage;
    tasks?: Array<{
      task_key: string;
      stage: string;
      state: string;
      series_display_name?: string;
    }>;
  };
  active_leases?: RawActiveLease[];
  throughput: {
    window_min?: number;
    committed_stages?: number;
    published_acks?: number;
    ep_per_hour?: number;
    sealed_ep_per_hour?: number | null;
    stages_per_hour?: number | null;
    active_burst_min?: number | null;
    by_action?: Record<string, RawActionThroughput>;
    live_publish?: RawLivePublish;
  };
  accounts: Record<string, RawAccountBreakdown>;
  nodes: RawNode[];
  recent_events?: RawRecentEvent[];
  bottlenecks?: RawBottleneck[];
  vault?: RawVaultInfo;
}

export interface WorkstationItem {
  id: string;
  name: string;
  role: string;
  status: StageStatus;
  loadPct: number;
  detail: string;
  slotsUsed: number;
  slotsTotal: number;
}

export interface FactoryStageView {
  id: FactoryStageId;
  step: number;
  phase: StagePhase;
  label: string;
  shortLabel: string;
  description: string;
  status: StageStatus;
  busyness: number;
  flowSpeed: number;
  tokenCount: number;
  queuedCount: number;
  doneCount: number;
  totalCount: number;
  headlineMetric: string;
  subMetric: string;
  activeTitle: string | null;
  workstations: WorkstationItem[];
}

export interface AccountSyncSummary {
  accountId: string;
  displayName: string;
  activeCount: number;
  syncedCount: number;
  pendingCount: number;
  progressPct: number;
  accentColor: string;
}

export interface PublishPulseEvent {
  id: string;
  accountId: string;
  accountLabel: string;
  title: string;
  actionLabel: string;
  at: string;
  accentColor: string;
}

export interface FactoryViewModel {
  stages: FactoryStageView[];
  totalActive: number;
  syncedCount: number;
  pendingSyncCount: number;
  vaultPendingCount: number;
  quarantinedCount: number;
  ratePerHour: number;
  medianSecPerItem: number | null;
  etaHours: number | null;
  isActivelySyncing: boolean;
  overallBusyness: number;
  globalFlowSpeed: number;
  accounts: AccountSyncSummary[];
  recentPulses: PublishPulseEvent[];
  latestAckId: string | null;
  latestAckTitle: string | null;
  latestAckAccountId: string | null;
  sourceLabel: string;
  updatedAt: string;
  bottleneckNote: string | null;
  errorCount: number;
}
