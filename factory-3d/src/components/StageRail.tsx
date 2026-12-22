import type { FactoryStageId, FactoryStageView } from '../data/types.ts';

interface StageRailProps {
  stages: FactoryStageView[];
  selectedStageId: FactoryStageId | null;
  hoveredStageId: FactoryStageId | null;
  onSelectStage: (id: FactoryStageId) => void;
  onHoverStage: (id: FactoryStageId | null) => void;
}

export function StageRail({
  stages,
  selectedStageId,
  hoveredStageId,
  onSelectStage,
  onHoverStage,
}: StageRailProps) {
  const preprod = stages.filter((s) => s.phase === 'preprod');
  const production = stages.filter((s) => s.phase === 'production');

  const renderItem = (st: FactoryStageView) => {
    const isSelected = selectedStageId === st.id;
    const isHovered = hoveredStageId === st.id;
    return (
      <button
        key={st.id}
        type="button"
        className={`rail-step status-${st.status}${isSelected ? ' is-selected' : ''}${isHovered ? ' is-hovered' : ''}`}
        onClick={() => onSelectStage(st.id)}
        onMouseEnter={() => onHoverStage(st.id)}
        onMouseLeave={() => onHoverStage(null)}
        aria-pressed={isSelected}
      >
        <span className="rail-dot" aria-hidden="true" />
        <span className="rail-num">{st.step}</span>
        <span className="rail-label">{st.shortLabel}</span>
      </button>
    );
  };

  return (
    <nav className="stage-rail" aria-label="工厂八步工序导航">
      <div className="rail-group">
        <span className="rail-phase-title">前期筹备</span>
        <div className="rail-steps">{preprod.map(renderItem)}</div>
      </div>
      <div className="rail-divider" aria-hidden="true" />
      <div className="rail-group">
        <span className="rail-phase-title">生产与发布</span>
        <div className="rail-steps">{production.map(renderItem)}</div>
      </div>
    </nav>
  );
}
