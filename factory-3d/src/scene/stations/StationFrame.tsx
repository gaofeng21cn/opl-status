import { useMemo, useRef, type ReactNode } from 'react';
import { useFrame } from '@react-three/fiber';
import * as THREE from 'three';
import type { FactoryStageView } from '../../data/types.ts';
import { PLINTH_HEIGHT } from '../layout.ts';
import { STATUS_COLORS, type SceneThemePalette } from '../themePalette.ts';

function createPlaqueTexture(
  step: number,
  shortLabel: string,
  metric: string,
  statusColor: string,
  theme: SceneThemePalette,
): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = 384;
  canvas.height = 104;
  const ctx = canvas.getContext('2d');
  if (ctx) {
    ctx.clearRect(0, 0, 384, 104);
    ctx.fillStyle = theme.plaqueBg;
    ctx.beginPath();
    ctx.roundRect(6, 6, 372, 92, 16);
    ctx.fill();
    ctx.strokeStyle = theme.plaqueBorder;
    ctx.lineWidth = 3;
    ctx.stroke();

    // 编号圆徽
    ctx.fillStyle = statusColor;
    ctx.beginPath();
    ctx.arc(48, 52, 24, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = '#ffffff';
    ctx.font = '700 28px "PingFang SC", system-ui, sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(String(step), 48, 53);

    // 短标题
    ctx.fillStyle = theme.plaqueText;
    ctx.font = '700 28px "PingFang SC", "Hiragino Sans GB", sans-serif';
    ctx.textAlign = 'left';
    ctx.fillText(shortLabel, 88, 38);

    // 核心指标
    ctx.fillStyle = theme.plaqueSubText;
    ctx.font = '500 21px "PingFang SC", "Hiragino Sans GB", sans-serif';
    const clipped = metric.length > 14 ? `${metric.slice(0, 14)}…` : metric;
    ctx.fillText(clipped, 88, 70);
  }
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 4;
  return tex;
}

interface StationFrameProps {
  stage: FactoryStageView;
  position: [number, number, number];
  size: [number, number];
  theme: SceneThemePalette;
  selected: boolean;
  hovered: boolean;
  onSelect: (id: FactoryStageView['id']) => void;
  onHover: (id: FactoryStageView['id'] | null) => void;
  children: ReactNode;
}

export function StationFrame({
  stage,
  position,
  size,
  theme,
  selected,
  hovered,
  onSelect,
  onHover,
  children,
}: StationFrameProps) {
  const [w, d] = size;
  const stColor = STATUS_COLORS[stage.status];
  const isNight = theme.mode === 'night';
  const pointLightRef = useRef<THREE.PointLight>(null);

  const plaqueTex = useMemo(
    () =>
      createPlaqueTexture(
        stage.step,
        stage.shortLabel,
        stage.headlineMetric,
        stColor.main,
        theme,
      ),
    [stage.step, stage.shortLabel, stage.headlineMetric, stColor.main, theme],
  );

  // 入口对数堆积盒数（最多 12 个视觉堆叠）
  const stackBoxes = useMemo(() => {
    const q = stage.queuedCount;
    if (q <= 0) return [] as Array<[number, number, number]>;
    const count = Math.min(12, Math.max(1, Math.round(Math.log10(q + 1) * 4)));
    const boxes: Array<[number, number, number]> = [];
    for (let i = 0; i < count; i += 1) {
      const col = i % 2;
      const row = Math.floor(i / 2) % 2;
      const layer = Math.floor(i / 4);
      boxes.push([
        -w / 2 + 0.34 + col * 0.25,
        PLINTH_HEIGHT + 0.08 + layer * 0.145,
        d / 2 - 0.36 - row * 0.24,
      ]);
    }
    return boxes;
  }, [stage.queuedCount, w, d]);

  const targetLamp =
    isNight && (stage.status === 'active' || stage.status === 'busy' || selected)
      ? stage.status === 'busy'
        ? 4.2
        : 3.1
      : isNight && hovered
        ? 1.5
        : 0;

  useFrame((_, rawDelta) => {
    if (pointLightRef.current) {
      pointLightRef.current.intensity = THREE.MathUtils.damp(
        pointLightRef.current.intensity,
        targetLamp,
        5,
        Math.min(rawDelta, 0.05),
      );
    }
  });

  const isHighlighted = selected || hovered;

  return (
    <group
      position={position}
      onClick={(e) => {
        e.stopPropagation();
        onSelect(stage.id);
      }}
      onPointerOver={(e) => {
        e.stopPropagation();
        onHover(stage.id);
        document.body.style.cursor = 'pointer';
      }}
      onPointerOut={(e) => {
        e.stopPropagation();
        onHover(null);
        document.body.style.cursor = 'auto';
      }}
    >
      {/* 微缩底座 */}
      <mesh position={[0, PLINTH_HEIGHT / 2, 0]} receiveShadow castShadow>
        <boxGeometry args={[w, PLINTH_HEIGHT, d]} />
        <meshStandardMaterial color={theme.stationPlinth} roughness={0.75} />
      </mesh>

      {/* 台面内嵌层 */}
      <mesh position={[0, PLINTH_HEIGHT + 0.004, 0]} receiveShadow>
        <boxGeometry args={[w - 0.16, 0.012, d - 0.16]} />
        <meshStandardMaterial color={theme.stationTop} roughness={0.82} />
      </mesh>

      {/* 前缘四色语义状态灯带 */}
      <mesh position={[0, PLINTH_HEIGHT * 0.55, d / 2 + 0.01]}>
        <boxGeometry args={[w - 0.35, 0.06, 0.04]} />
        <meshStandardMaterial
          color={stColor.main}
          emissive={stColor.glow}
          emissiveIntensity={stage.status === 'idle' ? 0.15 : isNight ? 1.55 : 0.72}
          roughness={0.25}
        />
      </mesh>

      {/* 悬停/选中边框光圈 */}
      {isHighlighted && (
        <mesh position={[0, 0.03, 0]} rotation={[-Math.PI / 2, 0, 0]}>
          <ringGeometry args={[Math.max(w, d) * 0.52, Math.max(w, d) * 0.55, 4]} />
          <meshBasicMaterial
            color={selected ? '#10b981' : theme.brassTrim}
            transparent
            opacity={selected ? 0.55 : 0.35}
            side={THREE.DoubleSide}
          />
        </mesh>
      )}

      {/* 夜间暖黄台灯光池 */}
      <pointLight
        ref={pointLightRef}
        position={[0, 2.35, 0.35]}
        color={stage.status === 'busy' ? '#ffbe6b' : '#ffd291'}
        distance={6.2}
        decay={1.8}
        intensity={0}
      />

      {/* 入口排队堆积料盘 */}
      {stackBoxes.length > 0 && (
        <group name={`queue-stack-${stage.id}`}>
          {stackBoxes.map((bp, i) => (
            <mesh key={i} position={bp} castShadow>
              <boxGeometry args={[0.21, 0.12, 0.2]} />
              <meshStandardMaterial
                color={stage.status === 'busy' ? '#d98a38' : '#6a7f96'}
                roughness={0.55}
              />
            </mesh>
          ))}
        </group>
      )}

      {/* 清晰立牌（微微仰角面向等距相机，更易辨识） */}
      <group position={[0, 1.94, -d / 2 + 0.14]} rotation={[-0.22, 0, 0]}>
        <mesh castShadow>
          <boxGeometry args={[2.42, 0.68, 0.06]} />
          <meshStandardMaterial color={theme.plaqueBorder} roughness={0.6} />
        </mesh>
        <mesh position={[0, 0, 0.036]}>
          <planeGeometry args={[2.32, 0.62]} />
          <meshBasicMaterial map={plaqueTex} />
        </mesh>
      </group>

      {/* 工位内部专属布景 */}
      <group position={[0, PLINTH_HEIGHT, 0]}>{children}</group>
    </group>
  );
}
