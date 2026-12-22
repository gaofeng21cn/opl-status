import { useEffect, useMemo, useRef, type ReactNode } from 'react';
import { useFrame } from '@react-three/fiber';
import * as THREE from 'three';
import { soundFx } from '../../audio/soundFx.ts';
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

    ctx.fillStyle = statusColor;
    ctx.beginPath();
    ctx.arc(48, 52, 24, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = '#ffffff';
    ctx.font = '700 28px "PingFang SC", system-ui, sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(String(step), 48, 53);

    ctx.fillStyle = theme.plaqueText;
    ctx.font = '700 28px "PingFang SC", "Hiragino Sans GB", sans-serif';
    ctx.textAlign = 'left';
    ctx.fillText(shortLabel, 88, 38);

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

function buildRoundedRectBorder(
  width: number,
  depth: number,
  radius: number,
  thickness: number,
): THREE.ShapeGeometry {
  const makeRoundedShape = (w: number, d: number, r: number) => {
    const hw = w * 0.5;
    const hd = d * 0.5;
    const cr = Math.min(r, hw * 0.45, hd * 0.45);
    const s = new THREE.Shape();
    s.moveTo(-hw + cr, -hd);
    s.lineTo(hw - cr, -hd);
    s.quadraticCurveTo(hw, -hd, hw, -hd + cr);
    s.lineTo(hw, hd - cr);
    s.quadraticCurveTo(hw, hd, hw - cr, hd);
    s.lineTo(-hw + cr, hd);
    s.quadraticCurveTo(-hw, hd, -hw, hd - cr);
    s.lineTo(-hw, -hd + cr);
    s.quadraticCurveTo(-hw, -hd, -hw + cr, -hd);
    return s;
  };

  const outer = makeRoundedShape(width + thickness * 2, depth + thickness * 2, radius + thickness);
  const inner = makeRoundedShape(width, depth, radius);
  outer.holes.push(inner);
  return new THREE.ShapeGeometry(outer, 10);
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
  const liftGroupRef = useRef<THREE.Group>(null);
  const plaqueGroupRef = useRef<THREE.Group>(null);
  const borderMatRef = useRef<THREE.MeshBasicMaterial>(null);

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

  const borderGeo = useMemo(
    () => buildRoundedRectBorder(w + 0.12, d + 0.12, 0.18, 0.06),
    [w, d],
  );

  useEffect(() => {
    return () => {
      plaqueTex.dispose();
      borderGeo.dispose();
    };
  }, [plaqueTex, borderGeo]);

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
        ? 4.6
        : 3.4
      : isNight && hovered
        ? 1.7
        : 0;

  const isHighlighted = selected || hovered;

  useFrame(({ clock }, rawDelta) => {
    const dt = Math.min(rawDelta, 0.05);
    if (pointLightRef.current) {
      pointLightRef.current.intensity = THREE.MathUtils.damp(
        pointLightRef.current.intensity,
        targetLamp,
        5,
        dt,
      );
    }
    if (liftGroupRef.current) {
      const targetLift = selected ? 0.048 : hovered ? 0.026 : 0;
      liftGroupRef.current.position.y = THREE.MathUtils.damp(
        liftGroupRef.current.position.y,
        targetLift,
        14,
        dt,
      );
    }
    if (plaqueGroupRef.current) {
      const targetScale = selected ? 1.07 : hovered ? 1.035 : 1.0;
      const nextS = THREE.MathUtils.damp(plaqueGroupRef.current.scale.x, targetScale, 14, dt);
      plaqueGroupRef.current.scale.setScalar(nextS);
    }
    if (borderMatRef.current && isHighlighted) {
      const pulse = 0.8 + Math.sin(clock.getElapsedTime() * 4.2) * 0.2;
      borderMatRef.current.opacity = (selected ? 0.82 : 0.48) * pulse;
    }
  });

  return (
    <group
      position={position}
      onClick={(e) => {
        e.stopPropagation();
        soundFx.playStationSelect(stage.step);
        onSelect(stage.id);
      }}
      onPointerOver={(e) => {
        e.stopPropagation();
        soundFx.playHoverTick();
        onHover(stage.id);
        document.body.style.cursor = 'pointer';
      }}
      onPointerOut={(e) => {
        e.stopPropagation();
        onHover(null);
        document.body.style.cursor = 'auto';
      }}
    >
      {/* 精准贴合工位轮廓的圆角矩形呼吸光框 */}
      {isHighlighted && (
        <mesh geometry={borderGeo} position={[0, 0.028, 0]} rotation={[-Math.PI / 2, 0, 0]}>
          <meshBasicMaterial
            ref={borderMatRef}
            color={selected ? '#10b981' : theme.brassTrim}
            transparent
            opacity={selected ? 0.8 : 0.48}
            side={THREE.DoubleSide}
            depthWrite={false}
          />
        </mesh>
      )}

      {/* 夜间暖黄台灯光池 */}
      <pointLight
        ref={pointLightRef}
        position={[0, 2.35, 0.35]}
        color={stage.status === 'busy' ? '#ffbe6b' : '#ffd291'}
        distance={6.5}
        decay={1.75}
        intensity={0}
      />

      {/* 整座工位支持悬停/选中弹簧微上浮 */}
      <group ref={liftGroupRef}>
        <mesh position={[0, PLINTH_HEIGHT / 2, 0]} receiveShadow castShadow>
          <boxGeometry args={[w, PLINTH_HEIGHT, d]} />
          <meshStandardMaterial color={theme.stationPlinth} roughness={0.68} />
        </mesh>

        <mesh position={[0, PLINTH_HEIGHT + 0.004, 0]} receiveShadow>
          <boxGeometry args={[w - 0.16, 0.012, d - 0.16]} />
          <meshStandardMaterial color={theme.stationTop} roughness={0.76} />
        </mesh>

        {/* 台面黄铜内嵌细边 */}
        <mesh position={[0, PLINTH_HEIGHT + 0.008, d / 2 - 0.09]}>
          <boxGeometry args={[w - 0.22, 0.014, 0.025]} />
          <meshStandardMaterial color={theme.brassTrim} roughness={0.3} metalness={0.82} />
        </mesh>

        {/* 前缘四色语义状态灯带 */}
        <mesh position={[0, PLINTH_HEIGHT * 0.55, d / 2 + 0.01]}>
          <boxGeometry args={[w - 0.35, 0.06, 0.04]} />
          <meshStandardMaterial
            color={stColor.main}
            emissive={stColor.glow}
            emissiveIntensity={stage.status === 'idle' ? 0.15 : isNight ? 1.75 : 0.82}
            roughness={0.22}
          />
        </mesh>

        {/* 入口排队堆积料盘 */}
        {stackBoxes.length > 0 && (
          <group name={`queue-stack-${stage.id}`}>
            {stackBoxes.map((bp, i) => (
              <mesh key={i} position={bp} castShadow>
                <boxGeometry args={[0.21, 0.12, 0.2]} />
                <meshStandardMaterial
                  color={stage.status === 'busy' ? '#d98a38' : '#6a7f96'}
                  roughness={0.5}
                />
              </mesh>
            ))}
          </group>
        )}

        {/* 清晰工位铭牌：前区挂工位后上方，后区采用微缩沙盘博物馆前缘斜置铜框铭牌，彻底让出中央传送带与循循兔巡场视野 */}
        <group
          ref={plaqueGroupRef}
          position={
            stage.phase === 'production'
              ? [0, 0.36, d / 2 + 0.24]
              : [0, 1.94, -d / 2 + 0.14]
          }
          rotation={[stage.phase === 'production' ? -0.68 : -0.22, 0, 0]}
        >
          <mesh castShadow>
            <boxGeometry
              args={
                stage.phase === 'production'
                  ? [2.16, 0.6, 0.055]
                  : [2.42, 0.68, 0.06]
              }
            />
            <meshStandardMaterial color={theme.plaqueBorder} roughness={0.48} />
          </mesh>
          <mesh position={[0, 0, 0.034]}>
            <planeGeometry
              args={
                stage.phase === 'production'
                  ? [2.06, 0.54]
                  : [2.32, 0.62]
              }
            />
            <meshBasicMaterial map={plaqueTex} />
          </mesh>
        </group>

        {/* 工位内部专属布景 */}
        <group position={[0, PLINTH_HEIGHT, 0]}>{children}</group>
      </group>
    </group>
  );
}
