import {
  ArrowLeft,
  Compass,
  Maximize2,
  Minimize2,
  Moon,
  Pause,
  Play,
  RotateCcw,
  Sun,
  Volume2,
  VolumeX,
  X,
} from 'lucide-react';
import { SCENE_PRESETS } from '../data/presets.ts';
import type { FactoryViewModel, PresetId, ThemeMode } from '../data/types.ts';

interface TopBarProps {
  model: FactoryViewModel;
  activePreset: PresetId;
  demoEnabled: boolean;
  isEmbedded: boolean;
  showMetrics: boolean;
  themeMode: ThemeMode;
  paused: boolean;
  isFollowing: boolean;
  followedStageLabel: string | null;
  soundEnabled: boolean;
  isFullscreen: boolean;
  onSelectPreset: (id: PresetId) => void;
  onToggleTheme: () => void;
  onTogglePause: () => void;
  onToggleFollow: () => void;
  onToggleSound: () => void;
  onResetView: () => void;
  onToggleFullscreen: () => void;
}

export function TopBar({
  model,
  activePreset,
  demoEnabled,
  isEmbedded,
  showMetrics,
  themeMode,
  paused,
  isFollowing,
  followedStageLabel,
  soundEnabled,
  isFullscreen,
  onSelectPreset,
  onToggleTheme,
  onTogglePause,
  onToggleFollow,
  onToggleSound,
  onResetView,
  onToggleFullscreen,
}: TopBarProps) {
  const rateText = model.isActivelySyncing
    ? `${model.ratePerHour.toFixed(1)} 篇/时`
    : '待命中';
  const etaText =
    model.isActivelySyncing && model.etaHours !== null
      ? `预计 ${model.etaHours.toFixed(1)}h`
      : `待发 ${model.pendingSyncCount}`;

  const metricsContent = showMetrics ? (
    <>
      <span>{`已同步 ${model.syncedCount}/${model.totalActive}`}</span>
      <span className="metric-sep" aria-hidden="true">·</span>
      <span>{rateText}</span>
      <span className="metric-sep" aria-hidden="true">·</span>
      <span>{etaText}</span>
      <span className="metric-sep source-only" aria-hidden="true">·</span>
      <span className="source-only">{model.sourceLabel}</span>
    </>
  ) : null;

  const presetControls = demoEnabled ? (
    <div className="segmented" role="radiogroup" aria-label="运行场景预设">
      {SCENE_PRESETS.map((preset) => {
        const active = activePreset === preset.id;
        return (
          <button
            key={preset.id}
            type="button"
            role="radio"
            aria-checked={active}
            className={active ? 'seg-item is-active' : 'seg-item'}
            title={preset.description}
            onClick={() => onSelectPreset(preset.id)}
          >
            {preset.label}
          </button>
        );
      })}
    </div>
  ) : null;

  const tourBadge = isFollowing ? (
    <div className={`tour-banner-pill${isEmbedded ? ' is-embedded' : ''}`} role="status">
      <span className="tour-live-dot" aria-hidden="true" />
      <span>{followedStageLabel ? `巡游跟拍 · ${followedStageLabel}` : '巡游跟拍中'}</span>
      <button
        type="button"
        className="tour-close-btn"
        aria-label="退出巡游跟拍"
        title="退出巡游跟拍 (Esc)"
        onClick={onToggleFollow}
      >
        <X size={13} />
      </button>
    </div>
  ) : null;

  // 嵌入模式（/autocast 原生第三个 Tab）：极简角标浮层
  if (isEmbedded) {
    return (
      <>
        {(showMetrics || demoEnabled) && (
          <div className="embed-hud-left">
            {showMetrics && <p className="embed-metrics-pill">{metricsContent}</p>}
            {presetControls}
          </div>
        )}
        {tourBadge}
        <div className="embed-hud-right">
          <button
            type="button"
            className={isFollowing ? 'icon-btn is-active' : 'icon-btn'}
            aria-label={isFollowing ? '退出单集跟拍导播' : '开启单集巡游跟拍'}
            aria-pressed={isFollowing}
            title={isFollowing ? '退出单集跟拍导播' : '开启单集巡游跟拍（也可直接点击履带胶囊）'}
            onClick={onToggleFollow}
          >
            <Compass size={16} />
          </button>
          <button
            type="button"
            className={soundEnabled ? 'icon-btn is-active' : 'icon-btn'}
            aria-label={soundEnabled ? '关闭微缩工坊音效' : '开启微缩工坊音效'}
            aria-pressed={soundEnabled}
            title={soundEnabled ? '关闭微缩工坊音效' : '开启微缩工坊音效'}
            onClick={onToggleSound}
          >
            {soundEnabled ? <Volume2 size={16} /> : <VolumeX size={16} />}
          </button>
          <button
            type="button"
            className="icon-btn"
            aria-label={paused ? '继续动画' : '暂停动画'}
            title={paused ? '继续动画' : '暂停动画'}
            onClick={onTogglePause}
          >
            {paused ? <Play size={16} /> : <Pause size={16} />}
          </button>
          <button
            type="button"
            className="icon-btn"
            aria-label="重置全景视角"
            title="重置全景视角"
            onClick={onResetView}
          >
            <RotateCcw size={16} />
          </button>
          <button
            type="button"
            className="icon-btn"
            aria-label={isFullscreen ? '退出全屏' : '全屏展开'}
            title={isFullscreen ? '退出全屏' : '全屏展开'}
            onClick={onToggleFullscreen}
          >
            {isFullscreen ? <Minimize2 size={16} /> : <Maximize2 size={16} />}
          </button>
        </div>
      </>
    );
  }

  return (
    <>
      <header className="top-bar">
        <div className="brand-group">
          <a className="back-link" href="/autocast?view=factory">
            <ArrowLeft size={14} />
            <span>数据看板</span>
          </a>
          <h1 className="brand-title">AutoCast 3D 实景工坊</h1>
          {showMetrics && <p className="brand-metrics">{metricsContent}</p>}
        </div>

        <div className="control-group">
          {presetControls}

          <button
            type="button"
            className={isFollowing ? 'icon-btn is-active' : 'icon-btn'}
            aria-label={isFollowing ? '退出单集跟拍导播' : '开启单集巡游跟拍'}
            aria-pressed={isFollowing}
            title={isFollowing ? '退出单集跟拍导播' : '开启单集巡游跟拍（也可直接点击履带胶囊）'}
            onClick={onToggleFollow}
          >
            <Compass size={16} />
          </button>

          <button
            type="button"
            className={soundEnabled ? 'icon-btn is-active' : 'icon-btn'}
            aria-label={soundEnabled ? '关闭微缩工坊音效' : '开启微缩工坊音效'}
            aria-pressed={soundEnabled}
            title={soundEnabled ? '关闭微缩工坊音效' : '开启微缩工坊音效'}
            onClick={onToggleSound}
          >
            {soundEnabled ? <Volume2 size={16} /> : <VolumeX size={16} />}
          </button>

          <button
            type="button"
            className="icon-btn"
            aria-label={paused ? '继续动画' : '暂停动画'}
            title={paused ? '继续动画' : '暂停动画'}
            onClick={onTogglePause}
          >
            {paused ? <Play size={16} /> : <Pause size={16} />}
          </button>

          <button
            type="button"
            className="icon-btn"
            aria-label={themeMode === 'day' ? '切换深色黑曜石模式' : '切换浅色瓷白模式'}
            title={themeMode === 'day' ? '切换深色黑曜石模式' : '切换浅色瓷白模式'}
            onClick={onToggleTheme}
          >
            {themeMode === 'day' ? <Moon size={16} /> : <Sun size={16} />}
          </button>

          <button
            type="button"
            className="icon-btn"
            aria-label="重置全景视角"
            title="重置全景视角"
            onClick={onResetView}
          >
            <RotateCcw size={16} />
          </button>
        </div>
      </header>
      {tourBadge}
    </>
  );
}
