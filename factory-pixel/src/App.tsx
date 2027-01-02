import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ExternalLink, Moon, Pause, Play, RotateCcw, Sun, X } from 'lucide-react';
import { adaptSnapshotToFactory } from '@factory-sdk/adapter';
import { persistOplTheme, readOplTheme, subscribeAutocastHostSync } from '@factory-sdk/bridge';
import { DEMO_BASE_SNAPSHOT } from '@factory-sdk/fallbackSnapshot';
import { SCENE_PRESETS } from '@factory-sdk/presets';
import type { FactoryStageId, PresetId, RawDashboardSnapshot, ThemeMode } from '@factory-sdk/types';
import { LiveAutocastPixelStage } from './engine/LiveAutocastPixelStage.ts';

type FeedState = 'loading' | 'live' | 'unauthenticated' | 'empty' | 'error';

export function App() {
  const searchParams = useMemo(() => new URLSearchParams(window.location.search), []);
  const demoEnabled = searchParams.get('demo') === '1';
  const isEmbedded = useMemo(() => {
    if (searchParams.get('embed') === '1') return true;
    try {
      return window.self !== window.top;
    } catch {
      return true;
    }
  }, [searchParams]);

  const hostRef = useRef<HTMLDivElement | null>(null);
  const stageRef = useRef<LiveAutocastPixelStage | null>(null);

  const [themeMode, setThemeMode] = useState<ThemeMode>(readOplTheme);
  const [activePreset, setActivePreset] = useState<PresetId>(demoEnabled ? 'full_sprint' : 'live');
  const [liveSnapshot, setLiveSnapshot] = useState<RawDashboardSnapshot | null>(null);
  const [feedState, setFeedState] = useState<FeedState>(demoEnabled ? 'live' : 'loading');
  const [visible, setVisible] = useState(true);
  const [selectedStageId, setSelectedStageId] = useState<FactoryStageId | null>(null);
  const [paused, setPaused] = useState(false);
  const [speed, setSpeed] = useState<1 | 2>(1);

  useEffect(() => {
    const scheme = themeMode === 'night' ? 'dark' : 'light';
    document.documentElement.setAttribute('data-theme', scheme);
    const meta = document.querySelector<HTMLMetaElement>('meta[name="color-scheme"]');
    if (meta) meta.content = scheme;
  }, [themeMode]);

  useEffect(() => {
    if (!isEmbedded) return undefined;
    return subscribeAutocastHostSync('pixel', {
      onTheme: (t) => setThemeMode(t),
      onVisible: (v) => setVisible(v),
      onSnapshot: (snap) => {
        setLiveSnapshot(snap);
        setFeedState('live');
      },
    });
  }, [isEmbedded]);

  useEffect(() => {
    if (activePreset !== 'live') return undefined;
    let cancelled = false;
    const fetchLive = async () => {
      try {
        const resp = await fetch('/api/tenant/autocast/live-floor', {
          cache: 'no-store',
          credentials: 'same-origin',
        });
        if (resp.status === 401 || resp.status === 403) {
          if (!cancelled) setFeedState('unauthenticated');
          return;
        }
        if (!resp.ok) throw new Error(`http_${resp.status}`);
        const payload = (await resp.json()) as {
          liveFloor?: { v3Snapshot?: RawDashboardSnapshot | null } | null;
        };
        const v3 = payload?.liveFloor?.v3Snapshot ?? null;
        if (!cancelled) {
          if (v3 && v3.conservation_check && Array.isArray(v3.nodes)) {
            setLiveSnapshot(v3);
            setFeedState('live');
          } else {
            setFeedState((prev) => (prev === 'live' ? prev : 'empty'));
          }
        }
      } catch {
        if (!cancelled) {
          if (demoEnabled) {
            setLiveSnapshot(DEMO_BASE_SNAPSHOT);
            setFeedState('live');
          } else {
            setFeedState((prev) => (prev === 'live' ? prev : 'error'));
          }
        }
      }
    };
    const shouldPoll = () => visible && !document.hidden;
    if (shouldPoll()) {
      void fetchLive();
    }
    const onVis = () => {
      if (shouldPoll()) void fetchLive();
    };
    document.addEventListener('visibilitychange', onVis);
    const timer = window.setInterval(() => {
      if (shouldPoll()) void fetchLive();
    }, 10000);
    return () => {
      cancelled = true;
      document.removeEventListener('visibilitychange', onVis);
      window.clearInterval(timer);
    };
  }, [activePreset, demoEnabled, visible]);

  const model = useMemo(() => {
    if (activePreset === 'live') {
      return adaptSnapshotToFactory(liveSnapshot ?? DEMO_BASE_SNAPSHOT, {
        sourceLabel: '实况同步',
      });
    }
    const preset = SCENE_PRESETS.find((p) => p.id === activePreset) ?? SCENE_PRESETS[0]!;
    return adaptSnapshotToFactory(preset.buildSnapshot(), {
      sourceLabel: preset.label,
      loadOverride: preset.defaultLoad,
    });
  }, [activePreset, liveSnapshot]);

  useEffect(() => {
    let mounted = true;
    const el = hostRef.current;
    if (!el) return undefined;
    LiveAutocastPixelStage.create(el, model, themeMode, (id) => setSelectedStageId(id)).then((st) => {
      if (!mounted) {
        st.destroy();
        return;
      }
      stageRef.current = st;
      st.setSelectedStage(selectedStageId);
      st.setPaused(paused);
      st.setVisible(visible);
      st.setSpeed(speed);
    });
    return () => {
      mounted = false;
      stageRef.current?.destroy();
      stageRef.current = null;
    };
    // Mount PixiJS once and push updates incrementally below
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    stageRef.current?.setModel(model);
  }, [model]);
  useEffect(() => {
    stageRef.current?.setTheme(themeMode);
  }, [themeMode]);
  useEffect(() => {
    stageRef.current?.setSelectedStage(selectedStageId);
  }, [selectedStageId]);
  useEffect(() => {
    stageRef.current?.setPaused(paused);
  }, [paused]);
  useEffect(() => {
    stageRef.current?.setVisible(visible);
  }, [visible]);
  useEffect(() => {
    stageRef.current?.setSpeed(speed);
  }, [speed]);

  const handleToggleTheme = useCallback(() => {
    setThemeMode((prev) => {
      const next: ThemeMode = prev === 'day' ? 'night' : 'day';
      persistOplTheme(next);
      return next;
    });
  }, []);

  const selectedStage = selectedStageId
    ? model.stages.find((s) => s.id === selectedStageId) ?? null
    : null;
  const loginHref = `/auth/login?returnTo=${encodeURIComponent(isEmbedded ? '/autocast?view=pixel' : '/autocast/pixel/')}`;

  return (
    <div className={`ap-root theme-${themeMode}`}>
      <div className="ap-canvas-host" ref={hostRef} />

      <div className="ap-hud-tl">
        <span className="ap-status-pill">
          <span className={`ap-dot is-${model.errorCount > 0 ? 'error' : model.isActivelySyncing ? 'active' : 'idle'}`} />
          <span>{model.sourceLabel}</span>
          <span>·</span>
          <span>{model.ratePerHour.toFixed(1)}/h</span>
        </span>
        {demoEnabled && (
          <div className="ap-seg-group" role="tablist" aria-label="演示场景预设">
            {SCENE_PRESETS.filter((p) => p.id !== 'live').map((p) => (
              <button
                key={p.id}
                type="button"
                className={`ap-seg-btn ${activePreset === p.id ? 'is-active' : ''}`}
                onClick={() => setActivePreset(p.id)}
              >
                {p.label}
              </button>
            ))}
          </div>
        )}
      </div>

      <div className="ap-hud-tr">
        <button type="button" className="ap-icon-btn" onClick={() => setSpeed((s) => (s === 1 ? 2 : 1))} title="倍速">
          {speed}x
        </button>
        <button
          type="button"
          className={`ap-icon-btn ${paused ? 'is-active' : ''}`}
          onClick={() => setPaused((p) => !p)}
          title={paused ? '继续' : '暂停'}
        >
          {paused ? <Play size={14} /> : <Pause size={14} />}
        </button>
        {!isEmbedded && (
          <button type="button" className="ap-icon-btn" onClick={handleToggleTheme} title="切换主题">
            {themeMode === 'night' ? <Sun size={14} /> : <Moon size={14} />}
          </button>
        )}
        <button
          type="button"
          className="ap-icon-btn"
          onClick={() => {
            setSelectedStageId(null);
            stageRef.current?.resetView();
          }}
          title="重置视角"
        >
          <RotateCcw size={14} />
        </button>
        {isEmbedded && (
          <a
            className="ap-icon-btn"
            href={`/autocast/pixel/${demoEnabled ? '?demo=1' : ''}`}
            target="_blank"
            rel="noopener noreferrer"
            title="全屏打开像素车间"
          >
            <ExternalLink size={14} />
          </a>
        )}
      </div>

      {selectedStage && (
        <aside className="ap-inspector" aria-label="工位实时详情">
          <div className="ap-insp-head">
            <span className={`ap-dot is-${selectedStage.status}`} />
            <div className="ap-insp-titles">
              <strong>{selectedStage.step}. {selectedStage.label}</strong>
              <span>{selectedStage.phase === 'preprod' ? '前期筹备工段' : '自动化生产与发布'}</span>
            </div>
            <button type="button" className="ap-close-btn" onClick={() => setSelectedStageId(null)} aria-label="关闭">
              <X size={14} />
            </button>
          </div>
          <div className="ap-metric-box">
            <span className="ap-metric-val">{selectedStage.headlineMetric}</span>
            <span className="ap-metric-sub">{selectedStage.subMetric}</span>
          </div>
          <p className="ap-insp-detail">{selectedStage.activeTitle || selectedStage.description}</p>
          {selectedStage.workstations.length > 0 && (
            <div className="ap-ws-list">
              {selectedStage.workstations.map((ws) => (
                <div className="ap-ws-row" key={ws.id}>
                  <div className="ap-ws-top">
                    <strong>{ws.name}</strong>
                    <span>{ws.loadPct}%</span>
                  </div>
                  <span>{ws.detail}</span>
                </div>
              ))}
            </div>
          )}
        </aside>
      )}

      <div className="ap-stage-rail" role="tablist" aria-label="8 大流水线工位">
        {model.stages.map((st) => (
          <button
            key={st.id}
            type="button"
            className={`ap-chip ${selectedStageId === st.id ? 'is-active' : ''}`}
            onClick={() => setSelectedStageId((prev) => (prev === st.id ? null : st.id))}
          >
            <span className={`ap-dot is-${st.status}`} />
            <span>{st.step} {st.shortLabel}</span>
          </button>
        ))}
      </div>

      {!demoEnabled && feedState === 'unauthenticated' && (
        <div className="ap-overlay">
          <div className="ap-overlay-card">
            <strong>需要登录查看实时产线</strong>
            <p className="ap-insp-detail">请先登录工作台会话以读取实时生产快照，或进入演示模式体验。</p>
            <a className="ap-overlay-cta" href={loginHref} target="_top">登录并查看</a>
          </div>
        </div>
      )}
    </div>
  );
}
