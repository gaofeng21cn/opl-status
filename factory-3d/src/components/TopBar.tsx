import { ArrowLeft, Moon, Pause, Play, RotateCcw, Sun } from 'lucide-react';
import { SCENE_PRESETS } from '../data/presets.ts';
import type { FactoryViewModel, PresetId, ThemeMode } from '../data/types.ts';

interface TopBarProps {
  model: FactoryViewModel;
  activePreset: PresetId;
  demoEnabled: boolean;
  themeMode: ThemeMode;
  paused: boolean;
  onSelectPreset: (id: PresetId) => void;
  onToggleTheme: () => void;
  onTogglePause: () => void;
  onResetView: () => void;
}

export function TopBar({
  model,
  activePreset,
  demoEnabled,
  themeMode,
  paused,
  onSelectPreset,
  onToggleTheme,
  onTogglePause,
  onResetView,
}: TopBarProps) {
  const rateText = model.isActivelySyncing
    ? `${model.ratePerHour.toFixed(1)} 篇/时`
    : '待命中';
  const etaText =
    model.isActivelySyncing && model.etaHours !== null
      ? `预计 ${model.etaHours.toFixed(1)}h`
      : `待发 ${model.pendingSyncCount}`;

  return (
    <header className="top-bar">
      <div className="brand-group">
        <a className="back-link" href="/autocast?view=factory">
          <ArrowLeft size={14} />
          <span>数据看板</span>
        </a>
        <h1 className="brand-title">AutoCast 3D 实景工坊</h1>
        <p className="brand-metrics">
          <span>{`已同步 ${model.syncedCount}/${model.totalActive}`}</span>
          <span className="metric-sep" aria-hidden="true">·</span>
          <span>{rateText}</span>
          <span className="metric-sep" aria-hidden="true">·</span>
          <span>{etaText}</span>
          <span className="metric-sep source-only" aria-hidden="true">·</span>
          <span className="source-only">{model.sourceLabel}</span>
        </p>
      </div>

      <div className="control-group">
        {demoEnabled && (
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
        )}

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
  );
}
