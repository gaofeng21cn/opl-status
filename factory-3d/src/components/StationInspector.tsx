import { X } from 'lucide-react';
import type {
  FactoryStageView,
  FactoryViewModel,
  PresetId,
} from '../data/types.ts';
import { STATUS_COLORS } from '../scene/themePalette.ts';

interface StationInspectorProps {
  model: FactoryViewModel;
  stage: FactoryStageView | null;
  activePreset: PresetId;
  demoEnabled: boolean;
  loadOverride: number | null;
  onChangeLoad: (val: number | null) => void;
  onClose: () => void;
}

export function StationInspector({
  model,
  stage,
  activePreset,
  demoEnabled,
  loadOverride,
  onChangeLoad,
  onClose,
}: StationInspectorProps) {
  if (!stage) return null;

  const stMeta = STATUS_COLORS[stage.status];
  const showSimSlider = demoEnabled && activePreset !== 'live';
  const sliderVal = Math.round((loadOverride ?? stage.busyness) * 100);

  return (
    <aside className="inspector-drawer" aria-label={`${stage.label}详情面板`}>
      <div className="inspector-head">
        <div>
          <p className="inspector-phase">
            {`步骤 ${stage.step} · ${stage.phase === 'preprod' ? '前期筹备工作室' : '自动化生产与发布车间'}`}
          </p>
          <h2 className="inspector-title">{stage.label}</h2>
        </div>
        <button
          type="button"
          className="icon-btn"
          aria-label="关闭详情面板"
          onClick={onClose}
        >
          <X size={16} />
        </button>
      </div>

      <p className="inspector-desc">{stage.description}</p>

      <div className="inspector-summary-row">
        <div className="summary-cell">
          <span className="summary-label">当前状态</span>
          <span className={`summary-value text-status-${stage.status}`}>
            {stMeta.label}
          </span>
        </div>
        <div className="summary-cell">
          <span className="summary-label">核心进度</span>
          <span className="summary-value">{stage.headlineMetric}</span>
        </div>
        <div className="summary-cell">
          <span className="summary-label">动线倍率</span>
          <span className="summary-value">
            {stage.flowSpeed > 0 ? `${stage.flowSpeed.toFixed(2)}x` : '静止'}
          </span>
        </div>
      </div>
      <p className="inspector-sub">{stage.subMetric}</p>

      {stage.activeTitle && (
        <div className="active-item-block">
          <span className="block-title">最近正在处理</span>
          <p className="active-item-text">{stage.activeTitle}</p>
        </div>
      )}

      <section className="inspector-section">
        <h3 className="block-title">
          {`工位下属工作台（${stage.workstations.length}）`}
        </h3>
        <div className="ws-list">
          {stage.workstations.map((ws) => (
            <div key={ws.id} className="ws-row">
              <div className="ws-top">
                <span className={`ws-dot status-${ws.status}`} aria-hidden="true" />
                <span className="ws-name">{ws.name}</span>
                <span className="ws-slot">
                  {`${ws.slotsUsed}/${ws.slotsTotal}`}
                </span>
              </div>
              <p className="ws-meta">{ws.role}</p>
              <p className="ws-detail">{ws.detail}</p>
            </div>
          ))}
        </div>
      </section>

      {stage.id === 'publish' && (
        <>
          <section className="inspector-section">
            <h3 className="block-title">账号同步进度</h3>
            <div className="account-list">
              {model.accounts.map((acc) => (
                <div key={acc.accountId} className="account-row">
                  <div className="account-top">
                    <span className="account-name">{acc.displayName}</span>
                    <span className="account-count">
                      {`${acc.syncedCount}/${acc.activeCount} (${acc.progressPct}%)`}
                    </span>
                  </div>
                  <div className="account-track">
                    <div
                      className="account-fill"
                      style={{
                        width: `${acc.progressPct}%`,
                        backgroundColor: acc.accentColor,
                      }}
                    />
                  </div>
                </div>
              ))}
            </div>
          </section>

          {model.recentPulses.length > 0 && (
            <section className="inspector-section">
              <h3 className="block-title">最近同步完成</h3>
              <ul className="pulse-list">
                {model.recentPulses.slice(0, 3).map((ev) => (
                  <li key={ev.id} className="pulse-item">
                    <span className="pulse-title">{ev.title}</span>
                    <span className="pulse-meta">
                      {`${ev.accountLabel} · ${ev.actionLabel}`}
                    </span>
                  </li>
                ))}
              </ul>
            </section>
          )}
        </>
      )}

      {showSimSlider && (
        <section className="inspector-section sim-section">
          <div className="sim-head">
            <label htmlFor="sim-load-range" className="block-title">
              模拟繁忙度滑块
            </label>
            <span className="sim-val">{`${sliderVal}%`}</span>
          </div>
          <input
            id="sim-load-range"
            type="range"
            min={0}
            max={100}
            step={5}
            value={sliderVal}
            onChange={(e) => onChangeLoad(Number(e.target.value) / 100)}
          />
          <p className="sim-hint">
            拖动滑块可实时感受传送带流速（上限 1.75x）、动作频率与夜间灯池变化。
          </p>
        </section>
      )}
    </aside>
  );
}
