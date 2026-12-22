import { useCallback, useEffect, useMemo, useState } from 'react';
import { soundFx } from './audio/soundFx.ts';
import { StageRail } from './components/StageRail.tsx';
import { StationInspector } from './components/StationInspector.tsx';
import { TopBar } from './components/TopBar.tsx';
import { adaptSnapshotToFactory } from './data/adapter.ts';
import { DEMO_BASE_SNAPSHOT } from './data/fallbackSnapshot.ts';
import { SCENE_PRESETS } from './data/presets.ts';
import type {
  FactoryStageId,
  PresetId,
  RawDashboardSnapshot,
  ThemeMode,
} from './data/types.ts';
import { FactoryCanvas } from './scene/FactoryCanvas.tsx';

type FeedState = 'loading' | 'live' | 'unauthenticated' | 'empty' | 'error';

const SUITE_SUBDOMAINS = new Set([
  'www', 'cloud', 'workspace', 'gateway', 'link', 'remote', 'mailx', 'desk', 'netfleet', 'status',
]);

function resolveCookieDomain(hostname: string): string {
  const host = (hostname || '').trim().toLowerCase();
  if (
    !host ||
    host === 'localhost' ||
    host.endsWith('.localhost') ||
    host.endsWith('.run.app') ||
    host.endsWith('.workers.dev') ||
    /^[0-9.]+$/.test(host) ||
    host.includes(':')
  ) {
    return '';
  }
  const parts = host.split('.');
  if (parts.length >= 3 && SUITE_SUBDOMAINS.has(parts[0]!)) {
    return `.${parts.slice(1).join('.')}`;
  }
  return parts.length === 2 ? `.${host}` : '';
}

function readOplTheme(): ThemeMode {
  const qTheme = new URLSearchParams(window.location.search).get('theme');
  if (qTheme === 'dark' || qTheme === 'night') return 'night';
  if (qTheme === 'light' || qTheme === 'day') return 'day';
  try {
    const m = document.cookie.match(/(?:^|;\s*)opl_theme=(light|dark|system)(?:;|$)/);
    if (m?.[1] === 'light') return 'day';
    if (m?.[1] === 'dark') return 'night';
    if (m?.[1] !== 'system') {
      const stored = localStorage.getItem('opl-theme');
      if (stored === 'light') return 'day';
      if (stored === 'dark') return 'night';
    }
  } catch {
    // 忽略受限存储环境
  }
  return window.matchMedia('(prefers-color-scheme: dark)').matches ? 'night' : 'day';
}

function persistOplTheme(mode: ThemeMode) {
  const scheme = mode === 'night' ? 'dark' : 'light';
  const sysDark = window.matchMedia('(prefers-color-scheme: dark)').matches;
  const sysScheme = sysDark ? 'dark' : 'light';
  const isExplicit = scheme !== sysScheme;

  document.documentElement.setAttribute('data-theme', scheme);
  const meta = document.querySelector<HTMLMetaElement>('meta[name="color-scheme"]');
  if (meta) meta.content = isExplicit ? scheme : 'light dark';

  try {
    if (isExplicit) localStorage.setItem('opl-theme', scheme);
    else localStorage.removeItem('opl-theme');
    const domain = resolveCookieDomain(location.hostname);
    const domainPart = domain ? `; Domain=${domain}` : '';
    const securePart = domain || location.protocol === 'https:' ? '; Secure' : '';
    const cookieVal = isExplicit ? scheme : 'system';
    document.cookie = `opl_theme=${cookieVal}${domainPart}; Path=/; Max-Age=31536000; SameSite=Lax${securePart}`;
  } catch {
    // 忽略受限存储环境
  }
}

export function App() {
  const searchParams = useMemo(() => new URLSearchParams(window.location.search), []);
  const demoEnabled = searchParams.get('demo') === '1';
  const initialTour = searchParams.get('tour') === '1';
  const isEmbedded = useMemo(() => {
    if (searchParams.get('embed') === '1') return true;
    try {
      return window.self !== window.top;
    } catch {
      return true;
    }
  }, [searchParams]);

  const [themeMode, setThemeMode] = useState<ThemeMode>(readOplTheme);
  const [activePreset, setActivePreset] = useState<PresetId>(demoEnabled ? 'full_sprint' : 'live');
  const [loadOverride, setLoadOverride] = useState<number | null>(null);
  const [liveSnapshot, setLiveSnapshot] = useState<RawDashboardSnapshot | null>(null);
  const [feedState, setFeedState] = useState<FeedState>(demoEnabled ? 'live' : 'loading');
  const [liveSourceLabel, setLiveSourceLabel] = useState<string>('实况同步');
  const [selectedStageId, setSelectedStageId] = useState<FactoryStageId | null>(null);
  const [hoveredStageId, setHoveredStageId] = useState<FactoryStageId | null>(null);
  const [followedTokenId, setFollowedTokenId] = useState<number | null>(initialTour ? 0 : null);
  const [followedStageIdx, setFollowedStageIdx] = useState<number>(0);
  const [soundEnabled, setSoundEnabled] = useState(false);
  const [paused, setPaused] = useState(false);
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [resetSignal, setResetSignal] = useState(0);
  const [reducedMotion, setReducedMotion] = useState(() =>
    window.matchMedia('(prefers-reduced-motion: reduce)').matches,
  );

  const handleToggleTheme = useCallback(() => {
    setThemeMode((prev) => {
      const next: ThemeMode = prev === 'day' ? 'night' : 'day';
      persistOplTheme(next);
      return next;
    });
  }, []);

  const handleToggleSound = useCallback(() => {
    setSoundEnabled((prev) => {
      const next = !prev;
      soundFx.setEnabled(next);
      return next;
    });
  }, []);

  const handleToggleFollow = useCallback(() => {
    setSelectedStageId(null);
    setFollowedTokenId((prev) => {
      const next = prev === null ? 0 : null;
      if (next !== null) {
        setPaused(false);
        soundFx.playStationSelect(1);
      } else {
        setResetSignal((n) => n + 1);
      }
      return next;
    });
  }, []);

  const handleToggleFullscreen = useCallback(() => {
    if (document.fullscreenElement) {
      void document.exitFullscreen().catch(() => {});
      return;
    }
    const el = document.documentElement;
    if (typeof el.requestFullscreen === 'function') {
      void el.requestFullscreen().catch(() => {
        window.open(`/autocast/3d/${demoEnabled ? '?demo=1' : ''}`, '_blank', 'noopener');
      });
    } else {
      window.open(`/autocast/3d/${demoEnabled ? '?demo=1' : ''}`, '_blank', 'noopener');
    }
  }, [demoEnabled]);

  useEffect(() => {
    const scheme = themeMode === 'night' ? 'dark' : 'light';
    document.documentElement.setAttribute('data-theme', scheme);
    const meta = document.querySelector<HTMLMetaElement>('meta[name="color-scheme"]');
    if (meta) meta.content = scheme;
  }, [themeMode]);

  useEffect(() => {
    const onFsChange = () => setIsFullscreen(Boolean(document.fullscreenElement));
    document.addEventListener('fullscreenchange', onFsChange);
    return () => document.removeEventListener('fullscreenchange', onFsChange);
  }, []);

  useEffect(() => {
    const mq = window.matchMedia('(prefers-reduced-motion: reduce)');
    const onChange = (e: MediaQueryListEvent) => setReducedMotion(e.matches);
    mq.addEventListener('change', onChange);
    return () => mq.removeEventListener('change', onChange);
  }, []);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setSelectedStageId(null);
        setFollowedTokenId((prev) => {
          if (prev !== null) setResetSignal((n) => n + 1);
          return null;
        });
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  // 同源 postMessage 零闪烁联动（父页面推送主题与实时 V3 快照）
  useEffect(() => {
    if (!isEmbedded) return;
    const onMessage = (ev: MessageEvent) => {
      if (ev.origin !== window.location.origin) return;
      const msg = ev.data as {
        type?: string;
        theme?: string;
        snapshot?: RawDashboardSnapshot | null;
      } | null;
      if (!msg || typeof msg !== 'object') return;
      if (msg.type === 'opl-3d-theme') {
        if (msg.theme === 'dark') setThemeMode('night');
        else if (msg.theme === 'light') setThemeMode('day');
      } else if (
        msg.type === 'opl-3d-snapshot' &&
        msg.snapshot &&
        msg.snapshot.conservation_check &&
        Array.isArray(msg.snapshot.nodes)
      ) {
        setLiveSnapshot(msg.snapshot);
        setFeedState('live');
        setLiveSourceLabel('实况同步');
      }
    };
    window.addEventListener('message', onMessage);
    try {
      window.parent.postMessage({ type: 'opl-3d-ready' }, window.location.origin);
    } catch {
      // 忽略独立运行或跨源测试上下文
    }
    return () => window.removeEventListener('message', onMessage);
  }, [isEmbedded]);

  // 实况模式下每 10s 读取同源 /api/tenant/autocast/live-floor 兜底轮询
  useEffect(() => {
    if (activePreset !== 'live') return;
    let cancelled = false;
    const useLocalProxy = import.meta.env.DEV && searchParams.get('source') === 'local';

    const fetchLive = async () => {
      try {
        if (useLocalProxy) {
          const resp = await fetch('/api/live-snapshot', { cache: 'no-store' });
          if (!resp.ok) throw new Error(`http_${resp.status}`);
          const data = (await resp.json()) as RawDashboardSnapshot;
          if (!cancelled && data?.conservation_check && Array.isArray(data.nodes)) {
            setLiveSnapshot(data);
            setFeedState('live');
            setLiveSourceLabel('本机实况');
          }
          return;
        }

        const resp = await fetch('/api/tenant/autocast/live-floor', {
          cache: 'no-store',
          credentials: 'same-origin',
        });
        if (resp.status === 401 || resp.status === 403) {
          if (!cancelled) setFeedState('unauthenticated');
          return;
        }
        if (!resp.ok) {
          if (import.meta.env.DEV && resp.status === 404) {
            const devResp = await fetch('/api/live-snapshot', { cache: 'no-store' });
            if (devResp.ok) {
              const devSnap = (await devResp.json()) as RawDashboardSnapshot;
              if (!cancelled && devSnap?.conservation_check && Array.isArray(devSnap.nodes)) {
                setLiveSnapshot(devSnap);
                setFeedState('live');
                setLiveSourceLabel('本机实况');
                return;
              }
            }
          }
          throw new Error(`http_${resp.status}`);
        }
        const payload = (await resp.json()) as {
          liveFloor?: { v3Snapshot?: RawDashboardSnapshot | null } | null;
        };
        const v3 = payload?.liveFloor?.v3Snapshot ?? null;
        if (!cancelled) {
          if (v3 && v3.conservation_check && Array.isArray(v3.nodes)) {
            setLiveSnapshot(v3);
            setFeedState('live');
            setLiveSourceLabel('实况同步');
          } else {
            setFeedState((prev) => (prev === 'live' ? prev : 'empty'));
          }
        }
      } catch {
        if (!cancelled) {
          if (demoEnabled) {
            setLiveSnapshot(DEMO_BASE_SNAPSHOT);
            setFeedState('live');
            setLiveSourceLabel('演示快照');
          } else {
            setFeedState((prev) => (prev === 'live' ? prev : 'error'));
          }
        }
      }
    };

    void fetchLive();
    const timer = window.setInterval(() => {
      void fetchLive();
    }, 10000);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [activePreset, demoEnabled, searchParams]);

  const model = useMemo(() => {
    if (activePreset === 'live') {
      const snap = liveSnapshot ?? DEMO_BASE_SNAPSHOT;
      return adaptSnapshotToFactory(snap, {
        sourceLabel: liveSnapshot ? liveSourceLabel : '待接入',
      });
    }
    const preset = SCENE_PRESETS.find((p) => p.id === activePreset) ?? SCENE_PRESETS[0]!;
    return adaptSnapshotToFactory(preset.buildSnapshot(), {
      sourceLabel: `模拟 · ${preset.label}`,
      loadOverride,
    });
  }, [activePreset, liveSnapshot, liveSourceLabel, loadOverride]);

  const selectedStage = useMemo(
    () => model.stages.find((s) => s.id === selectedStageId) ?? null,
    [model.stages, selectedStageId],
  );

  const followedStageLabel = useMemo(() => {
    if (followedTokenId === null) return null;
    const st = model.stages[followedStageIdx];
    return st ? `步骤 ${st.step} ${st.shortLabel}` : null;
  }, [followedTokenId, followedStageIdx, model.stages]);

  const handleSelectPreset = (id: PresetId) => {
    setActivePreset(id);
    const found = SCENE_PRESETS.find((p) => p.id === id);
    setLoadOverride(found?.defaultLoad ?? null);
    if (id !== 'live') setFeedState('live');
  };

  const handleResetView = () => {
    setSelectedStageId(null);
    setFollowedTokenId(null);
    setResetSignal((n) => n + 1);
  };

  const showMetrics = demoEnabled || (activePreset === 'live' && feedState === 'live' && liveSnapshot !== null);
  const showOverlay =
    !demoEnabled && (feedState === 'unauthenticated' || feedState === 'empty' || feedState === 'error');
  const loginHref = `/auth/login?returnTo=${encodeURIComponent(isEmbedded ? '/autocast?view=3d' : '/autocast/3d/')}`;

  return (
    <div className={`app-shell theme-${themeMode}${isEmbedded ? ' is-embedded' : ''}`}>
      <div className="canvas-stage">
        <FactoryCanvas
          model={model}
          themeMode={themeMode}
          selectedStageId={selectedStageId}
          hoveredStageId={hoveredStageId}
          followedTokenId={followedTokenId}
          paused={paused}
          reducedMotion={reducedMotion}
          resetSignal={resetSignal}
          onSelectStage={setSelectedStageId}
          onHoverStage={setHoveredStageId}
          onSelectFollowToken={setFollowedTokenId}
          onFollowedStageChange={setFollowedStageIdx}
        />
      </div>

      <TopBar
        model={model}
        activePreset={activePreset}
        demoEnabled={demoEnabled}
        isEmbedded={isEmbedded}
        showMetrics={showMetrics}
        themeMode={themeMode}
        paused={paused}
        isFollowing={followedTokenId !== null}
        followedStageLabel={followedStageLabel}
        soundEnabled={soundEnabled}
        isFullscreen={isFullscreen}
        onSelectPreset={handleSelectPreset}
        onToggleTheme={handleToggleTheme}
        onTogglePause={() => setPaused((p) => !p)}
        onToggleFollow={handleToggleFollow}
        onToggleSound={handleToggleSound}
        onResetView={handleResetView}
        onToggleFullscreen={handleToggleFullscreen}
      />

      {model.bottleneckNote && !showOverlay && followedTokenId === null && (
        <div className={`hint-strip${isEmbedded ? ' is-embedded' : ''}`} role="status">
          <span className="hint-dot" aria-hidden="true" />
          <span>{model.bottleneckNote}</span>
        </div>
      )}

      {showOverlay && (
        <div className="status-overlay-card" role="status">
          {feedState === 'unauthenticated' && (
            <>
              <h2 className="overlay-title">登录后查看实时三维工坊</h2>
              <p className="overlay-desc">
                三维工坊复用状态站登录会话，仅读取你当前空间的实时生产与发布快照。
              </p>
              <div className="overlay-actions">
                <a className="overlay-cta" href={loginHref} target="_top">前往登录</a>
                <a className="overlay-secondary" href="/" target="_top">返回状态页</a>
              </div>
            </>
          )}
          {feedState === 'empty' && (
            <>
              <h2 className="overlay-title">暂未收到车间遥测快照</h2>
              <p className="overlay-desc">
                当前空间尚未上报实时制作与发布数据，请先在数据看板完成采集接入。
              </p>
              {!isEmbedded && (
                <div className="overlay-actions">
                  <a className="overlay-cta" href="/autocast?view=factory">前往数据看板</a>
                </div>
              )}
            </>
          )}
          {feedState === 'error' && (
            <>
              <h2 className="overlay-title">暂时无法获取实况数据</h2>
              <p className="overlay-desc">
                网络或上游快照服务暂不可达，稍后会自动重试。
              </p>
              {!isEmbedded && (
                <div className="overlay-actions">
                  <a className="overlay-secondary" href="/autocast?view=factory">返回数据看板</a>
                </div>
              )}
            </>
          )}
        </div>
      )}

      <StageRail
        stages={model.stages}
        selectedStageId={selectedStageId}
        hoveredStageId={hoveredStageId}
        onSelectStage={(id) => {
          setFollowedTokenId(null);
          const next = id === selectedStageId ? null : id;
          if (next) {
            const st = model.stages.find((s) => s.id === next);
            soundFx.playStationSelect(st?.step ?? 1);
          }
          setSelectedStageId(next);
        }}
        onHoverStage={(id) => {
          if (id) soundFx.playHoverTick();
          setHoveredStageId(id);
        }}
      />

      <StationInspector
        model={model}
        stage={selectedStage}
        activePreset={activePreset}
        demoEnabled={demoEnabled}
        loadOverride={loadOverride}
        onChangeLoad={setLoadOverride}
        onClose={() => setSelectedStageId(null)}
      />
    </div>
  );
}

export default App;
