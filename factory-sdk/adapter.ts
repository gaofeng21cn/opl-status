import type {
  AccountSyncSummary,
  FactoryStageView,
  FactoryViewModel,
  PublishPulseEvent,
  RawDashboardSnapshot,
  RawNode,
  StageStatus,
  WorkstationItem,
} from './types.ts';

const CHANNEL_PALETTE = ['#d96b4e', '#0369a1', '#0f766e', '#7c3aed', '#b45309'];

const ACTION_LABELS: Record<string, string> = {
  swap_video: '原位换视频',
  swap_cover: '原位换封面',
  swap_carousel: '原位换图文',
  republish_deleted: '重发修复',
  publish_new: '新片首发',
  publish: '新片发布',
  build_video: '画面渲染封装',
  render: '画面渲染封装',
};

export function clamp(val: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, val));
}

/**
 * 非线性速度映射：空闲必为 0，活跃态平滑提速且严格封顶 1.75x。
 */
export function computeFlowSpeed(status: StageStatus, busyness: number): number {
  if (status === 'idle') return 0;
  const b = clamp(busyness, 0.05, 1);
  return Number(Math.min(1.75, 0.85 + 0.9 * Math.pow(b, 0.7)).toFixed(2));
}

function computeTokenCount(status: StageStatus, busyness: number): number {
  if (status === 'idle') return 0;
  return clamp(Math.round(2 + busyness * 5), 2, 7);
}

function nodeStatusToStage(node: RawNode, busy: number): StageStatus {
  if (node.status === 'error' || node.status === 'failed') return 'error';
  if (node.status !== 'online') return 'idle';
  return busy > 0 ? 'active' : 'idle';
}

const CANONICAL_NODE_DISPLAY_NAMES: Record<string, string> = {
  'WS-M5': 'Mac Mini M5 Pro',
  'WS-4090': 'WS-4090',
  'WS-3090': 'WS-3090',
  'WS-M4MAX': 'MacBook Pro M4 Max',
  'WS-MBA-M2': 'MacBook Air M2',
  'WS-M1MAX': 'MacBook Pro M1 Max',
  'WS-IMAC': 'iMac Core i9',
  'PUB-03': 'MacBook Pro Core i9',
};

function formatNodeMeta(node: RawNode): { name: string; role: string } {
  const roleParts = (node.role || 'worker').split('+').filter(Boolean);
  const roleLabel = roleParts
    .map((p) => {
      if (p === 'publisher') return '独立发布';
      if (p === 'render-worker') return '渲染节点';
      if (p === 'tts-worker') return '配音推理';
      if (p === 'state-hub') return '主控调度';
      if (p === 'reconciler') return '对账服务';
      return p;
    })
    .join(' · ');
  const upperId = node.node_id.trim().toUpperCase();
  return {
    name: CANONICAL_NODE_DISPLAY_NAMES[upperId] ?? upperId,
    role: roleLabel,
  };
}

function resolveAccountColor(
  accountId: string,
  indexMap: Map<string, number>,
): string {
  const idx = indexMap.get(accountId) ?? 0;
  return CHANNEL_PALETTE[idx % CHANNEL_PALETTE.length]!;
}

export function adaptSnapshotToFactory(
  snap: RawDashboardSnapshot,
  opts?: { sourceLabel?: string; loadOverride?: number | null },
): FactoryViewModel {
  const override =
    opts?.loadOverride !== undefined && opts?.loadOverride !== null
      ? clamp(opts.loadOverride, 0, 1)
      : null;

  const totalActive = snap.conservation_check?.total_active ?? 0;
  const syncedCount =
    snap.throughput?.live_publish?.synced_count ??
    snap.conservation_check?.aligned_count ??
    0;
  const pendingSyncCount =
    snap.throughput?.live_publish?.pending_count ??
    snap.queue_depth?.live_pending ??
    snap.conservation_check?.live_pending_count ??
    0;
  const vaultPendingCount =
    snap.queue_depth?.vault_pending ??
    snap.conservation_check?.vault_pending_count ??
    0;
  const quarantinedCount =
    snap.queue_depth?.quarantined ??
    snap.conservation_check?.quarantined_count ??
    0;
  const complianceBlocked =
    snap.preprod?.script?.compliance_blocked ??
    snap.conservation_check?.blocked_compliance_count ??
    0;

  const nodes = Array.isArray(snap.nodes) ? snap.nodes : [];
  const lp = snap.throughput?.live_publish;
  const bottlenecks = Array.isArray(snap.bottlenecks) ? snap.bottlenecks : [];
  const perfBottleneckStages = new Set(
    bottlenecks
      .filter((b) => b.kind !== 'error' && b.level !== 'critical' && b.stage)
      .map((b) => b.stage as string),
  );
  const errorBottleneckStages = new Set(
    bottlenecks
      .filter((b) => b.kind === 'error' || b.level === 'critical')
      .map((b) => (b.stage ?? 'video') as string),
  );

  const failedTotal = Object.values(snap.throughput?.by_action ?? {}).reduce(
    (sum, item) => sum + (item.failed ?? 0),
    0,
  );

  const hubNode = nodes.find((n) => n.slots?.vault?.mounted !== undefined);
  const vaultInfo = hubNode?.slots?.vault ?? snap.vault;

  const sortedAccounts = Object.values(snap.accounts ?? {}).sort(
    (a, b) => b.total_active - a.total_active,
  );
  const colorIdxMap = new Map<string, number>();
  sortedAccounts.forEach((acc, i) => colorIdxMap.set(acc.account_id, i));

  const accounts: AccountSyncSummary[] = sortedAccounts.map((acc) => {
    const pct =
      acc.total_active > 0
        ? Number(((acc.aligned_count / acc.total_active) * 100).toFixed(1))
        : 0;
    return {
      accountId: acc.account_id,
      displayName: acc.display_name || acc.account_id,
      activeCount: acc.total_active,
      syncedCount: acc.aligned_count,
      pendingCount: acc.live_pending_count,
      progressPct: pct,
      accentColor: resolveAccountColor(acc.account_id, colorIdxMap),
    };
  });

  const applyLoad = (
    baseStatus: StageStatus,
    baseBusy: number,
  ): { status: StageStatus; busy: number } => {
    if (override === null) {
      return {
        status: baseStatus,
        busy: baseStatus === 'idle' ? 0 : clamp(baseBusy, 0.08, 1),
      };
    }
    if (override <= 0.02) {
      return { status: 'idle', busy: 0 };
    }
    const status: StageStatus =
      baseStatus === 'error' ? 'error' : override >= 0.85 ? 'busy' : 'active';
    return { status, busy: clamp(override, 0.08, 1) };
  };

  // ① 选题调研与证据
  const research = snap.preprod?.research;
  const resActive = research?.active_count ?? 0;
  const resQueued = research?.queued_count ?? 0;
  const resBaseStatus: StageStatus =
    (research?.blocked_count ?? 0) > 0
      ? 'error'
      : resActive > 0
        ? resQueued > 15
          ? 'busy'
          : 'active'
        : 'idle';
  const resL = applyLoad(
    resBaseStatus,
    resActive > 0 ? clamp(0.42 + resActive * 0.15, 0.35, 0.95) : 0,
  );

  // ② 脚本与分镜编写
  const script = snap.preprod?.script;
  const scrActive = script?.active_count ?? 0;
  const scrQueued = script?.queued_count ?? 0;
  const scrReady = script?.episodes_ready ?? totalActive;
  const scrBaseStatus: StageStatus =
    complianceBlocked > 0
      ? 'error'
      : scrActive > 0
        ? scrQueued > 12
          ? 'busy'
          : 'active'
        : 'idle';
  const scrL = applyLoad(
    scrBaseStatus,
    scrActive > 0 ? clamp(0.42 + scrActive * 0.16, 0.35, 0.95) : 0,
  );

  // ③ 视觉与剪纸素材
  const assets = snap.preprod?.assets;
  const astActive = assets?.active_count ?? 0;
  const astQueued = assets?.queued_count ?? 0;
  const astBaseStatus: StageStatus =
    (assets?.blocked_count ?? 0) > 0
      ? 'error'
      : astActive > 0
        ? astQueued > 12
          ? 'busy'
          : 'active'
        : 'idle';
  const astL = applyLoad(
    astBaseStatus,
    astActive > 0 ? clamp(0.4 + astActive * 0.18, 0.35, 0.92) : 0,
  );

  // ④ AI 配音合成（严格按真实 tts_busy 判断，0 活跃必为 idle）
  const ttsNodes = nodes.filter((n) => (n.capabilities ?? []).includes('tts'));
  const ttsBusy = ttsNodes.reduce((s, n) => s + Number(n.slots?.tts_busy ?? 0), 0);
  const ttsTotal = ttsNodes.reduce((s, n) => s + Number(n.slots?.tts_total ?? 1), 0);
  const ttsWorkstations: WorkstationItem[] = ttsNodes.map((n) => {
    const busy = Number(n.slots?.tts_busy ?? 0);
    const total = Number(n.slots?.tts_total ?? 1);
    const online = n.status === 'online';
    const meta = formatNodeMeta(n);
    const effBusy = override !== null ? Math.round(override * total) : busy;
    const pct = total > 0 ? Math.round((effBusy / total) * 100) : 0;
    const voiceVer = n.slots?.sub_engines?.voice_engine ? ` · TTS v${n.slots.sub_engines.voice_engine}` : '';
    const protoSuffix = n.slots?.hot_reload_protocol ? ' · pgid热重载' : n.slots?.subprocess_mode ? ' · 子进程隔离' : '';
    return {
      id: `${n.node_id}-tts`,
      name: meta.name,
      role: `${n.slots?.tts_device === 'mps' ? '本地 MPS 推理槽' : 'GPU 音频推理槽'}${voiceVer}${protoSuffix}`,
      status:
        override !== null && override > 0.02
          ? override >= 0.85
            ? 'busy'
            : 'active'
          : nodeStatusToStage(n, busy),
      loadPct: override !== null ? Math.round(override * 100) : pct,
      detail:
        override !== null && override > 0.02
          ? `模拟合成中 · ${effBusy}/${total} 通道`
          : !online
            ? n.status === 'sleeping'
              ? '休眠节能中 · 按需唤醒'
              : '当前离线'
            : busy > 0
              ? `配音合成中 · ${busy}/${total} 通道`
              : `在线待命 · ${total} 通道空闲`,
      slotsUsed: effBusy,
      slotsTotal: total,
    };
  });
  const hasAudioWork = ttsBusy > 0;
  const audioRatio = ttsTotal > 0 ? ttsBusy / ttsTotal : 0;
  const hasAudioPerfBottleneck = perfBottleneckStages.has('audio');
  const audBaseStatus: StageStatus = errorBottleneckStages.has('audio')
    ? 'error'
    : !hasAudioWork
      ? 'idle'
      : hasAudioPerfBottleneck || audioRatio >= 0.85
        ? 'busy'
        : 'active';
  const audL = applyLoad(audBaseStatus, hasAudioWork ? audioRatio : 0);

  // ⑤ 字幕时间轴对齐
  const srtNodes = nodes.filter((n) => (n.capabilities ?? []).includes('srt'));
  const srtActiveHint =
    ttsBusy > 0 || (snap.throughput?.by_action?.srt?.committed ?? 0) > 0;
  const srtWorkstations: WorkstationItem[] = srtNodes.map((n) => {
    const meta = formatNodeMeta(n);
    const online = n.status === 'online';
    const running = override !== null ? override > 0.02 : online && srtActiveHint;
    const subVer = n.slots?.sub_engines?.subtitle_engine ? ` · 字幕 v${n.slots.sub_engines.subtitle_engine}` : '';
    return {
      id: `${n.node_id}-srt`,
      name: meta.name,
      role: `词界切分与多音字校准${subVer}`,
      status: running ? (override !== null && override >= 0.85 ? 'busy' : 'active') : 'idle',
      loadPct: override !== null ? Math.round(override * 100) : running ? 48 : 0,
      detail: running
        ? '正在执行字幕时间轴对齐'
        : online
          ? '在线就绪 · 等待音频送入'
          : n.status === 'sleeping'
            ? '休眠待命'
            : '离线',
      slotsUsed: running ? 1 : 0,
      slotsTotal: 1,
    };
  });
  const srtBaseStatus: StageStatus = errorBottleneckStages.has('srt')
    ? 'error'
    : srtActiveHint
      ? 'active'
      : 'idle';
  const srtL = applyLoad(srtBaseStatus, srtActiveHint ? 0.52 : 0);

  // ⑥ 画面渲染封装：核心修复——0 活跃槽且 0 入库积压时必为 idle（绝不因历史窗口均耗而标高负载/1.65x）
  const renderNodes = nodes.filter((n) => (n.capabilities ?? []).includes('render'));
  const renderBusy = renderNodes.reduce((s, n) => s + Number(n.slots?.render_busy ?? 0), 0);
  const renderTotal = renderNodes.reduce((s, n) => s + Number(n.slots?.render_total ?? 1), 0);
  const renderOnlineSlots = renderNodes
    .filter((n) => n.status === 'online')
    .reduce((s, n) => s + Number(n.slots?.render_total ?? 1), 0);
  const renderWorkstations: WorkstationItem[] = renderNodes.map((n) => {
    const meta = formatNodeMeta(n);
    const busy = Number(n.slots?.render_busy ?? 0);
    const total = Number(n.slots?.render_total ?? 1);
    const online = n.status === 'online';
    const effBusy =
      override !== null
        ? Math.min(total, Math.max(override > 0.02 ? 1 : 0, Math.round(override * total)))
        : busy;
    const pct = total > 0 ? Math.round((effBusy / total) * 100) : 0;
    const encoder = n.slots?.render_encoder ? ` · ${n.slots.render_encoder}` : '';
    const renderEngineTag = n.slots?.sub_engines?.subtitle_engine
      ? ` · Sub v${n.slots.sub_engines.subtitle_engine}`
      : n.slots?.sub_engines?.stage_engine
        ? ` · Stage v${n.slots.sub_engines.stage_engine}`
        : '';
    const protoTag = n.slots?.hot_reload_protocol ? ' · pgid热重载' : '';
    const frames = n.slots?.render_frames_total
      ? ` · 累计 ${Math.round(n.slots.render_frames_total / 1000)}k 帧`
      : '';
    const nodeStatus: StageStatus =
      override !== null
        ? override <= 0.02
          ? 'idle'
          : override >= 0.85
            ? 'busy'
            : 'active'
        : nodeStatusToStage(n, busy);
    return {
      id: `${n.node_id}-render`,
      name: meta.name,
      role: `${n.slots?.gpu_name ?? '渲染算力槽'}${encoder}${renderEngineTag}${protoTag}`,
      status: nodeStatus,
      loadPct: override !== null ? Math.round(override * 100) : pct,
      detail:
        override !== null && override > 0.02
          ? `渲染运行中 · ${effBusy}/${total} 槽位${frames}`
          : !online
            ? n.status === 'sleeping'
              ? '休眠节能 · 按需唤醒'
              : '离线未接入'
            : busy > 0
              ? `渲染进行中 · ${busy}/${total} 槽位${frames}`
              : `在线空闲 · ${total} 槽位待命${frames}`,
      slotsUsed: effBusy,
      slotsTotal: total,
    };
  });

  const renderOnlineRatio =
    renderOnlineSlots > 0
      ? renderBusy / renderOnlineSlots
      : renderTotal > 0
        ? renderBusy / renderTotal
        : 0;
  const hasVideoWork = renderBusy > 0 || vaultPendingCount > 0;
  const hasVideoPerfBottleneck =
    perfBottleneckStages.has('video') || perfBottleneckStages.has('build_video');
  const vidBaseStatus: StageStatus =
    errorBottleneckStages.has('video') || quarantinedCount > 0
      ? 'error'
      : !hasVideoWork
        ? 'idle'
        : hasVideoPerfBottleneck || renderOnlineRatio >= 0.85 || vaultPendingCount > 15
          ? 'busy'
          : 'active';
  const vidBaseBusy = hasVideoWork
    ? Math.max(
        renderOnlineRatio,
        vaultPendingCount > 0 ? clamp(vaultPendingCount / 30, 0.35, 0.92) : 0.35,
      )
    : 0;
  const vidL = applyLoad(vidBaseStatus, vidBaseBusy);

  // ⑦ 封面质检与入库
  const vaultMounted = vaultInfo?.mounted ?? true;
  const freeTib = vaultInfo?.free_tib;
  const totalTib = vaultInfo?.total_tib;
  const covBaseStatus: StageStatus = !vaultMounted
    ? 'error'
    : vaultPendingCount > 0
      ? vaultPendingCount > 20
        ? 'busy'
        : 'active'
      : 'idle';
  const covL = applyLoad(
    covBaseStatus,
    vaultPendingCount > 0 ? clamp(0.35 + vaultPendingCount / 40, 0.35, 0.95) : 0,
  );

  // ⑧ 平台发布与同步
  const ratePerHour = Number(lp?.rate_per_hour ?? 0);
  const isActivelySyncing =
    override !== null ? override > 0.02 : Boolean(lp?.is_actively_syncing);
  const pubBaseStatus: StageStatus =
    failedTotal > 0 || errorBottleneckStages.has('publish')
      ? 'error'
      : !isActivelySyncing
        ? 'idle'
        : ratePerHour >= 110 || pendingSyncCount > 2200
          ? 'busy'
          : 'active';
  const pubBaseBusy = isActivelySyncing
    ? clamp(ratePerHour > 0 ? ratePerHour / 130 : 0.45, 0.28, 0.96)
    : 0;
  const pubL = applyLoad(pubBaseStatus, pubBaseBusy);

  const pubEffRate =
    override !== null
      ? override <= 0.02
        ? 0
        : Number((override * 138).toFixed(1))
      : ratePerHour;
  const pubEffMedian =
    override !== null
      ? pubEffRate > 0
        ? Number((3600 / pubEffRate).toFixed(1))
        : null
      : (lp?.median_sec_per_item ?? null);
  const pubEffEta =
    pubEffRate > 0 && pendingSyncCount > 0
      ? Number((pendingSyncCount / pubEffRate).toFixed(1))
      : (lp?.eta_hours ?? null);

  const pubWorkstations: WorkstationItem[] = accounts.map((acc, idx) => {
    const isLatest = lp?.last_ack_account_id === acc.accountId;
    const channelActive =
      override !== null
        ? override > 0.02 && idx < 2
        : isActivelySyncing && (isLatest || acc.pendingCount > 0) && idx < 2;
    return {
      id: `pub-ch-${acc.accountId}`,
      name: `${acc.displayName} 通道`,
      role: idx < 2 ? '独立发布浏览器窗口' : '队列排期通道',
      status: channelActive
        ? override !== null && override >= 0.85
          ? 'busy'
          : 'active'
        : 'idle',
      loadPct: channelActive ? (isLatest ? 82 : 54) : 0,
      detail: `已同步 ${acc.syncedCount}/${acc.activeCount} · 待发 ${acc.pendingCount} 集`,
      slotsUsed: channelActive ? 1 : 0,
      slotsTotal: 1,
    };
  });

  const stages: FactoryStageView[] = [
    {
      id: 'research',
      step: 1,
      phase: 'preprod',
      label: '选题调研与证据',
      shortLabel: '调研证据',
      description: '汇总系列简报、文献依据与核验线索，确保每集立项有据可查。',
      status: resL.status,
      busyness: resL.busy,
      flowSpeed: computeFlowSpeed(resL.status, resL.busy),
      tokenCount: computeTokenCount(resL.status, resL.busy),
      queuedCount: resQueued,
      doneCount: research?.briefs_count ?? 0,
      totalCount: research?.briefs_count ?? 0,
      headlineMetric: `简报 ${research?.briefs_count ?? 0} 份`,
      subMetric: `证据 ${research?.evidence_count ?? 0} 份 · 覆盖 ${research?.series_covered ?? 0} 季`,
      activeTitle: resActive > 0 ? '正在梳理新一季选题证据包' : null,
      workstations: [
        {
          id: 'res-briefs',
          name: '选题蓝图整理台',
          role: '系列简报归档',
          status: resL.status,
          loadPct: Math.round(resL.busy * 100),
          detail: `已归档 ${research?.briefs_count ?? 0} 份系列简报`,
          slotsUsed: resL.status === 'idle' ? 0 : 1,
          slotsTotal: 1,
        },
        {
          id: 'res-evidence',
          name: '文献证据核验台',
          role: '循证资料交叉核对',
          status: resL.status,
          loadPct: Math.round(resL.busy * 90),
          detail: `已沉淀 ${research?.evidence_count ?? 0} 份证据文档`,
          slotsUsed: resL.status === 'idle' ? 0 : 1,
          slotsTotal: 1,
        },
      ],
    },
    {
      id: 'script',
      step: 2,
      phase: 'preprod',
      label: '脚本与分镜编写',
      shortLabel: '脚本分镜',
      description: '完成口播断句、多音字注音、分镜编排与发布合规预检。',
      status: scrL.status,
      busyness: scrL.busy,
      flowSpeed: computeFlowSpeed(scrL.status, scrL.busy),
      tokenCount: computeTokenCount(scrL.status, scrL.busy),
      queuedCount: scrQueued,
      doneCount: scrReady,
      totalCount: totalActive,
      headlineMetric: `${scrReady}/${totalActive} 就绪`,
      subMetric: complianceBlocked > 0 ? `合规拦截 ${complianceBlocked} 集` : '合规预检全通过',
      activeTitle: scrActive > 0 ? '正在打磨口播节奏与分镜卡片' : null,
      workstations: [
        {
          id: 'scr-writer',
          name: '口播与分镜工作台',
          role: '分镜编排与断句注音',
          status: scrL.status,
          loadPct: Math.round(scrL.busy * 100),
          detail: `已就绪 ${scrReady} 集 · 口播源 ${script?.narration_files ?? scrReady} 份`,
          slotsUsed: scrL.status === 'idle' ? 0 : 1,
          slotsTotal: 1,
        },
        {
          id: 'scr-guard',
          name: '双面合规质检闸',
          role: '正文与画面文字审查',
          status: complianceBlocked > 0 ? 'error' : scrL.status,
          loadPct: complianceBlocked > 0 ? 100 : Math.round(scrL.busy * 85),
          detail: complianceBlocked > 0 ? `${complianceBlocked} 集待修订` : '当前 0 集拦截',
          slotsUsed: complianceBlocked > 0 ? 1 : 0,
          slotsTotal: 1,
        },
      ],
    },
    {
      id: 'assets',
      step: 3,
      phase: 'preprod',
      label: '视觉与剪纸素材',
      shortLabel: '剪纸素材',
      description: '准备分层立体剪纸切片、前后对照图组与系列美术设定。',
      status: astL.status,
      busyness: astL.busy,
      flowSpeed: computeFlowSpeed(astL.status, astL.busy),
      tokenCount: computeTokenCount(astL.status, astL.busy),
      queuedCount: astQueued,
      doneCount: assets?.curated_assets_total ?? 0,
      totalCount: assets?.curated_assets_total ?? 0,
      headlineMetric: `剪纸 ${assets?.curated_assets_total ?? 0} 件`,
      subMetric: `对照 ${assets?.paired_reveal_sets ?? 0} 组 · 设定 ${assets?.style_guides_count ?? 0} 季`,
      activeTitle: astActive > 0 ? '正在分层精修立体剪纸贴图' : null,
      workstations: [
        {
          id: 'ast-cutouts',
          name: '剪纸分层裁切桌',
          role: '透明通道素材精修',
          status: astL.status,
          loadPct: Math.round(astL.busy * 100),
          detail: `库内共 ${assets?.curated_assets_total ?? 0} 件精选素材`,
          slotsUsed: astL.status === 'idle' ? 0 : 1,
          slotsTotal: 1,
        },
        {
          id: 'ast-pairs',
          name: '前后对照图组灯箱',
          role: '轮廓对齐揭秘图组',
          status: astL.status,
          loadPct: Math.round(astL.busy * 85),
          detail: `已对齐 ${assets?.paired_reveal_sets ?? 0} 组前后对照`,
          slotsUsed: astL.status === 'idle' ? 0 : 1,
          slotsTotal: 1,
        },
        {
          id: 'ast-bible',
          name: '美术设定档案架',
          role: '配色与剧场风格规范',
          status: 'idle',
          loadPct: 0,
          detail: `已收录 ${assets?.style_guides_count ?? 0} 季视觉设定`,
          slotsUsed: 0,
          slotsTotal: 1,
        },
      ],
    },
    {
      id: 'audio',
      step: 4,
      phase: 'production',
      label: 'AI 配音合成',
      shortLabel: '配音合成',
      description: '跨节点整集连续合成旁白语音，控制句间音色与响度平滑过渡。',
      status: audL.status,
      busyness: audL.busy,
      flowSpeed: computeFlowSpeed(audL.status, audL.busy),
      tokenCount: computeTokenCount(audL.status, audL.busy),
      queuedCount: 0,
      doneCount: totalActive,
      totalCount: totalActive,
      headlineMetric:
        audL.status === 'idle'
          ? '当前待命'
          : `${override !== null ? Math.max(1, Math.round(override * ttsTotal)) : ttsBusy}/${ttsTotal} 槽运行`,
      subMetric:
        audL.status === 'idle' && hasAudioPerfBottleneck
          ? `当前空闲 · 近 60 分钟窗口曾有耗时偏高`
          : `${ttsNodes.filter((n) => n.status === 'online').length}/${ttsNodes.length} 台语音节点在线`,
      activeTitle: audL.status === 'idle' ? null : '正在合成连续旁白音轨',
      workstations: ttsWorkstations,
    },
    {
      id: 'srt',
      step: 5,
      phase: 'production',
      label: '字幕时间轴对齐',
      shortLabel: '字幕对齐',
      description: '依据词边界与节拍对齐字幕时间轴，避免专有名词与数字断行。',
      status: srtL.status,
      busyness: srtL.busy,
      flowSpeed: computeFlowSpeed(srtL.status, srtL.busy),
      tokenCount: computeTokenCount(srtL.status, srtL.busy),
      queuedCount: 0,
      doneCount: totalActive,
      totalCount: totalActive,
      headlineMetric: srtL.status === 'idle' ? '全部对齐' : '实时对齐中',
      subMetric: `${totalActive}/${totalActive} 集通过字幕校验`,
      activeTitle: srtL.status === 'idle' ? null : '正在校准双语字幕与节奏切点',
      workstations: srtWorkstations,
    },
    {
      id: 'video',
      step: 6,
      phase: 'production',
      label: '画面渲染封装',
      shortLabel: '渲染封装',
      description: '多机位并发渲染立体纸艺剧场画面并压制成片，动态分配算力槽位。',
      status: vidL.status,
      busyness: vidL.busy,
      flowSpeed: computeFlowSpeed(vidL.status, vidL.busy),
      tokenCount: computeTokenCount(vidL.status, vidL.busy),
      queuedCount: vaultPendingCount,
      doneCount: totalActive - vaultPendingCount,
      totalCount: totalActive,
      headlineMetric:
        vidL.status === 'idle'
          ? '待命空闲'
          : override !== null
            ? `${Math.max(1, Math.round(override * renderTotal))}/${renderTotal} 槽运行`
            : `${renderBusy}/${renderOnlineSlots || renderTotal} 活跃槽位`,
      subMetric: !hasVideoWork && hasVideoPerfBottleneck
        ? '当前已空闲 · 近 60 分钟窗口渲染均耗偏高'
        : hasVideoPerfBottleneck
          ? '渲染平均耗时偏高 · 建议增配并行节点'
          : `${renderNodes.filter((n) => n.status === 'online').length}/${renderNodes.length} 台渲染节点在线`,
      activeTitle:
        vidL.status === 'idle'
          ? null
          : hasVideoPerfBottleneck
            ? '高负载渲染中 · 队列温和消化'
            : '正在合成 24fps 立体纸艺画面',
      workstations: renderWorkstations,
    },
    {
      id: 'cover',
      step: 7,
      phase: 'production',
      label: '封面质检与入库',
      shortLabel: '质检入库',
      description: '完成成片质量评分、封面排版检查并封存归档至共享存储库。',
      status: covL.status,
      busyness: covL.busy,
      flowSpeed: computeFlowSpeed(covL.status, covL.busy),
      tokenCount: computeTokenCount(covL.status, covL.busy),
      queuedCount: vaultPendingCount,
      doneCount: totalActive - vaultPendingCount,
      totalCount: totalActive,
      headlineMetric: vaultMounted ? '仓库已挂载' : '仓库未连接',
      subMetric:
        freeTib !== undefined && freeTib !== null && totalTib
          ? `剩余 ${freeTib.toFixed(1)} / ${totalTib.toFixed(1)} TiB`
          : `已封存 ${totalActive} 集`,
      activeTitle:
        covL.status === 'idle' ? null : '正在执行光学质检与档案封装',
      workstations: [
        {
          id: 'cov-qa',
          name: '光学质检扫描门',
          role: '画面动态分与空白帧检测',
          status: quarantinedCount > 0 ? 'error' : covL.status,
          loadPct: Math.round(covL.busy * 100),
          detail: quarantinedCount > 0 ? `${quarantinedCount} 集待人工复核` : '质检零异常',
          slotsUsed: covL.status === 'idle' ? 0 : 1,
          slotsTotal: 1,
        },
        {
          id: 'cov-nas',
          name: 'Vault 档案阵列',
          role: '共享存储归档仓库',
          status: !vaultMounted ? 'error' : covL.status === 'idle' ? 'idle' : 'active',
          loadPct:
            freeTib !== undefined && freeTib !== null && totalTib
              ? Math.round(((totalTib - freeTib) / totalTib) * 100)
              : 36,
          detail: vaultMounted
            ? `可用 ${freeTib ? freeTib.toFixed(1) : '--'} TiB · 已封存 ${totalActive} 集`
            : '请检查存储挂载状态',
          slotsUsed: vaultMounted ? 1 : 0,
          slotsTotal: 1,
        },
      ],
    },
    {
      id: 'publish',
      step: 8,
      phase: 'production',
      label: '平台发布与同步',
      shortLabel: '发布同步',
      description: '通过独立发布工作站双账号并行同步视频、封面与合规文案。',
      status: pubL.status,
      busyness: pubL.busy,
      flowSpeed: computeFlowSpeed(pubL.status, pubL.busy),
      tokenCount: computeTokenCount(pubL.status, pubL.busy),
      queuedCount: pendingSyncCount,
      doneCount: syncedCount,
      totalCount: totalActive,
      headlineMetric:
        pubL.status === 'idle'
          ? `待发 ${pendingSyncCount} 集`
          : `${pubEffRate.toFixed(1)} 篇/时`,
      subMetric:
        pubEffEta !== null && pubL.status !== 'idle'
          ? `中位 ${Math.round(pubEffMedian ?? 55)}s/篇 · 预计 ${pubEffEta.toFixed(1)}h`
          : `已同步 ${syncedCount}/${totalActive} 集`,
      activeTitle: lp?.last_ack_title ?? null,
      workstations: pubWorkstations,
    },
  ];

  const recentPulses: PublishPulseEvent[] = (snap.recent_events ?? [])
    .slice(0, 6)
    .map((ev, i) => {
      const accId = ev.account_id ?? sortedAccounts[0]?.account_id ?? 'channel-a';
      const acc = snap.accounts?.[accId];
      return {
        id: `${ev.event_id ?? i}-${ev.created_at ?? ''}`,
        accountId: accId,
        accountLabel: acc?.display_name || accId,
        title: ev.title || ev.episode_key || '已完成同步',
        actionLabel: ACTION_LABELS[ev.action_kind ?? ''] ?? '状态同步',
        at: ev.created_at ?? '',
        accentColor: resolveAccountColor(accId, colorIdxMap),
      };
    });

  const activeStages = stages.filter((s) => s.status !== 'idle');
  const overallBusyness =
    activeStages.length > 0
      ? Number(
          (activeStages.reduce((sum, s) => sum + s.busyness, 0) / stages.length).toFixed(2),
        )
      : 0;
  const globalFlowSpeed =
    activeStages.length > 0
      ? Number(Math.max(...activeStages.map((s) => s.flowSpeed)).toFixed(2))
      : 0;

  // 仅当瓶颈对应环节此刻确有活跃/高负载工作时才在顶部显示实时瓶颈条（杜绝“空闲却报高负载”的矛盾）
  const activeBottleneck = bottlenecks.find((b) => {
    if (b.kind === 'error') return false;
    const mappedId = b.stage === 'build_video' ? 'video' : b.stage;
    if (!mappedId) return activeStages.length > 0;
    const st = stages.find((s) => s.id === mappedId);
    return st ? st.status !== 'idle' : false;
  });

  const errorCount =
    quarantinedCount +
    complianceBlocked +
    failedTotal +
    stages.filter((s) => s.status === 'error').length;

  return {
    stages,
    totalActive,
    syncedCount,
    pendingSyncCount,
    vaultPendingCount,
    quarantinedCount,
    ratePerHour: pubEffRate,
    medianSecPerItem: pubEffMedian,
    etaHours: pubEffEta,
    isActivelySyncing: pubL.status !== 'idle',
    overallBusyness,
    globalFlowSpeed,
    accounts,
    recentPulses,
    latestAckId: lp?.last_ack_at ?? recentPulses[0]?.id ?? null,
    latestAckTitle: lp?.last_ack_title ?? recentPulses[0]?.title ?? null,
    latestAckAccountId: lp?.last_ack_account_id ?? recentPulses[0]?.accountId ?? null,
    sourceLabel: opts?.sourceLabel ?? '实况数据',
    updatedAt: snap.generated_at ?? new Date().toISOString(),
    bottleneckNote: activeBottleneck ? `${activeBottleneck.title}` : null,
    errorCount,
  };
}
