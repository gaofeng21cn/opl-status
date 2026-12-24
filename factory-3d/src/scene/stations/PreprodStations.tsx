import { useRef } from 'react';
import { useFrame } from '@react-three/fiber';
import * as THREE from 'three';
import type { FactoryStageView } from '../../data/types.ts';
import { MiniatureWorker } from '../MiniatureWorker.tsx';
import {
  GlbBookshelf,
  GlbCraftBench,
  GlbDeskLamp,
  GlbPapercutTheatre,
  GlbResearchDesk,
  GlbScriptDesk,
} from '../models/GlbAssets.tsx';
import type { SceneThemePalette } from '../themePalette.ts';

interface PreprodStationProps {
  stage: FactoryStageView;
  theme: SceneThemePalette;
  paused: boolean;
  reducedMotion: boolean;
  selected?: boolean;
}

export function ResearchStationContent({
  stage,
  theme,
  paused,
  reducedMotion,
  selected = false,
}: PreprodStationProps) {
  const isLit = stage.status === 'active' || stage.status === 'busy';
  const isNight = theme.mode === 'night';
  const pageFlipRef = useRef<THREE.Mesh>(null);

  useFrame(({ clock }) => {
    if (!pageFlipRef.current) return;
    if (isLit && !paused && !reducedMotion) {
      const cycle = (clock.getElapsedTime() * (0.8 + stage.flowSpeed * 0.35)) % (Math.PI * 2);
      const flip = Math.max(0, Math.sin(cycle));
      pageFlipRef.current.rotation.z = flip * 1.15;
    } else {
      pageFlipRef.current.rotation.z = 0.08;
    }
  });

  return (
    <group name="station-research">
      {/* CC0 KayKit + Kenney 多层精装文献档案书柜 (.glb) */}
      <GlbBookshelf position={[-1.25, 0, -0.82]} scale={0.96} />

      {/* CC0 Kenney 抽屉办公桌 + 人体工学转椅 + KayKit 立式证据框与精装书叠 (.glb) */}
      <group position={[0.45, 0, 0.08]}>
        <GlbResearchDesk />

        {/* 摊开文献册 + 自动翻页纸页（精确落于 Kenney 桌面 y = 0.48m） */}
        <group position={[-0.24, 0.502, 0.05]} rotation={[0, 0.16, 0]}>
          <mesh castShadow>
            <boxGeometry args={[0.48, 0.04, 0.34]} />
            <meshStandardMaterial color={theme.paperCream} roughness={0.80} />
          </mesh>
          <mesh ref={pageFlipRef} position={[0, 0.025, 0]}>
            <boxGeometry args={[0.22, 0.01, 0.31]} />
            <meshStandardMaterial color="#ffffff" roughness={0.76} />
          </mesh>
        </group>

        {/* 拉丝钛银放大镜微缩道具 */}
        <group position={[0.10, 0.492, 0.15]} rotation={[0, -0.45, 0]}>
          <mesh rotation={[-Math.PI / 2, 0, 0]}>
            <ringGeometry args={[0.052, 0.072, 18]} />
            <meshStandardMaterial
              color={theme.brassTrim}
              roughness={0.22}
              metalness={0.85}
              side={THREE.DoubleSide}
            />
          </mesh>
          <mesh position={[0, 0, 0.105]} rotation={[Math.PI / 2, 0, 0]}>
            <cylinderGeometry args={[0.011, 0.013, 0.095, 10]} />
            <meshStandardMaterial color={theme.woodBaseDark} roughness={0.48} />
          </mesh>
        </group>

        {/* CC0 KayKit 建筑师台灯 (.glb) */}
        <GlbDeskLamp
          position={[-0.60, 0.478, -0.18]}
          rotationY={0.45}
          isLit={isLit}
          isNight={isNight}
          scale={0.96}
        />
      </group>

      <MiniatureWorker
        position={[0.32, 0, 0.8]}
        rotationY={Math.PI}
        role="research"
        shirtColor="#4a7fa8"
        status={stage.status}
        flowSpeed={stage.flowSpeed}
        paused={paused}
        reducedMotion={reducedMotion}
        isNight={isNight}
        celebrateKey={selected ? 'sel' : null}
        phaseOffset={0.4}
      />
    </group>
  );
}

export function ScriptStationContent({
  stage,
  theme,
  paused,
  reducedMotion,
  selected = false,
}: PreprodStationProps) {
  const isLit = stage.status === 'active' || stage.status === 'busy';
  const isNight = theme.mode === 'night';
  const stampHeadRef = useRef<THREE.Group>(null);
  const stampRingRef = useRef<THREE.Mesh>(null);
  const cursorLineRef = useRef<THREE.Mesh>(null);

  const boardCards = [
    [-0.78, 1.00, '#e89973'],
    [-0.38, 1.00, '#7ab8a3'],
    [0.02, 1.00, '#8ab0d1'],
    [-0.78, 0.72, '#e8d084'],
    [-0.38, 0.72, '#c79bc9'],
    [0.74, 0.86, '#95c488'],
  ] as const;

  useFrame(({ clock }) => {
    const t = clock.getElapsedTime();
    if (stampHeadRef.current && stampRingRef.current) {
      if (isLit && !paused && !reducedMotion) {
        const period = (t * (0.55 + stage.flowSpeed * 0.25)) % 1;
        let y = 0.74;
        if (period < 0.25) {
          y = 0.74 + (period / 0.25) * 0.15;
        } else if (period < 0.36) {
          const p = (period - 0.25) / 0.11;
          y = 0.89 - p * 0.185;
        } else if (period < 0.62) {
          const p = (period - 0.36) / 0.26;
          y = 0.705 + p * 0.035;
        }
        stampHeadRef.current.position.y = y;

        if (period >= 0.35 && period <= 0.82) {
          const rp = (period - 0.35) / 0.47;
          stampRingRef.current.visible = true;
          stampRingRef.current.scale.setScalar(0.5 + rp * 1.4);
          (stampRingRef.current.material as THREE.MeshBasicMaterial).opacity = (1 - rp) * 0.75;
        } else {
          stampRingRef.current.visible = false;
        }
      } else {
        stampHeadRef.current.position.y = 0.74;
        stampRingRef.current.visible = false;
      }
    }

    if (cursorLineRef.current && isLit && !paused && !reducedMotion) {
      cursorLineRef.current.scale.x = 0.45 + Math.abs(Math.sin(t * 3.6)) * 0.55;
    }
  });

  return (
    <group name="station-script">
      {/* CC0 Kenney 办公桌 + 双联带底座显示器 + 人体工学椅 + KayKit 分镜画框墙 (.glb) */}
      <GlbScriptDesk />

      {/* 嵌入后墙 KayKit 分镜画框内的彩色分镜卡片 */}
      {boardCards.map(([cx, cy, col], i) => (
        <mesh key={i} position={[cx, cy, -0.825]}>
          <boxGeometry args={[i === 5 ? 0.44 : 0.32, i === 5 ? 0.46 : 0.20, 0.012]} />
          <meshStandardMaterial color={col} roughness={0.76} />
        </mesh>
      ))}

      {/* 左显示器黑曜石玻璃表面的实时脚本游标与代码脉动条 */}
      <group position={[-0.61, 0.77, -0.008]} rotation={[0, 0.14, 0]}>
        <mesh ref={cursorLineRef} position={[0, 0.04, 0]}>
          <boxGeometry args={[0.38, 0.032, 0.006]} />
          <meshBasicMaterial color={isLit ? '#5eead4' : '#334155'} />
        </mesh>
        <mesh position={[-0.05, -0.03, 0]}>
          <boxGeometry args={[0.28, 0.024, 0.006]} />
          <meshBasicMaterial color={isLit ? '#38bdf8' : '#283548'} />
        </mesh>
      </group>

      {/* 右显示器玻璃表面的分镜节拍预览条 */}
      <group position={[0.13, 0.77, -0.008]} rotation={[0, -0.14, 0]}>
        <mesh position={[-0.04, 0.04, 0]}>
          <boxGeometry args={[0.32, 0.03, 0.006]} />
          <meshBasicMaterial color={isLit ? '#fbbf24' : '#334155'} />
        </mesh>
        <mesh position={[0.02, -0.03, 0]}>
          <boxGeometry args={[0.26, 0.024, 0.006]} />
          <meshBasicMaterial color={isLit ? '#34d399' : '#283548'} />
        </mesh>
      </group>

      <GlbDeskLamp
        position={[-1.02, 0.478, 0.28]}
        rotationY={0.7}
        isLit={isLit}
        isNight={isNight}
        scale={0.86}
      />

      {/* 动态合规翡翠绿盖章台（蓄力抬起 → 盖戳 → 翡翠光环扩散） */}
      <group position={[1.28, 0, 0.2]}>
        <mesh position={[0, 0.34, 0]} castShadow receiveShadow>
          <boxGeometry args={[0.64, 0.68, 0.64]} />
          <meshStandardMaterial color={theme.stationPlinth} roughness={0.52} />
        </mesh>
        <mesh position={[0, 0.686, 0]}>
          <boxGeometry args={[0.42, 0.016, 0.46]} />
          <meshStandardMaterial color={theme.paperCream} roughness={0.78} />
        </mesh>
        <mesh
          ref={stampRingRef}
          position={[0, 0.7, 0]}
          rotation={[-Math.PI / 2, 0, 0]}
          visible={false}
        >
          <ringGeometry args={[0.14, 0.19, 22]} />
          <meshBasicMaterial
            color="#10b981"
            transparent
            opacity={0.7}
            side={THREE.DoubleSide}
            depthWrite={false}
          />
        </mesh>
        <group ref={stampHeadRef} position={[0, 0.74, 0]}>
          <mesh castShadow>
            <cylinderGeometry args={[0.155, 0.175, 0.12, 18]} />
            <meshStandardMaterial
              color="#10b981"
              emissive="#10b981"
              emissiveIntensity={isLit ? 0.78 : 0.2}
              roughness={0.24}
            />
          </mesh>
          <mesh position={[0, 0.1, 0]} castShadow>
            <cylinderGeometry args={[0.052, 0.068, 0.12, 16]} />
            <meshStandardMaterial color={theme.brassTrim} roughness={0.22} metalness={0.86} />
          </mesh>
          <mesh position={[0, 0.17, 0]} castShadow>
            <sphereGeometry args={[0.066, 16, 12]} />
            <meshStandardMaterial color={theme.brassTrim} roughness={0.22} metalness={0.88} />
          </mesh>
        </group>
      </group>

      <MiniatureWorker
        position={[-0.25, 0, 0.85]}
        rotationY={Math.PI}
        role="script"
        shirtColor="#d97b59"
        status={stage.status}
        flowSpeed={stage.flowSpeed}
        paused={paused}
        reducedMotion={reducedMotion}
        isNight={isNight}
        celebrateKey={selected ? 'sel' : null}
        phaseOffset={1.2}
      />
    </group>
  );
}

export function AssetsStationContent({
  stage,
  theme,
  paused,
  reducedMotion,
  selected = false,
}: PreprodStationProps) {
  const isLit = stage.status === 'active' || stage.status === 'busy';
  const isNight = theme.mode === 'night';

  return (
    <group name="station-assets">
      {/* 独创招牌：五层独立视差与乌篷船动态中国剪纸皮影戏台 (.glb，含光线投射顶点 AO) */}
      <GlbPapercutTheatre
        position={[0.92, 0, -0.52]}
        rotationY={-0.42}
        scale={1.14}
        active={isLit}
        flowSpeed={stage.flowSpeed}
        paused={paused}
        reducedMotion={reducedMotion}
      />

      {/* CC0 KayKit 手作长案台 + 高脚圆凳 + 后排物料收纳矮柜 (.glb) */}
      <GlbCraftBench />

      {/* 落于 KayKit 长案台顶面 (y = 0.48m) 的手工切割垫、剪纸层、钛银钢尺与微倾斜透光临摹板 */}
      <group position={[-0.68, 0.482, 0.15]}>
        <mesh position={[0.18, 0.012, 0.02]} receiveShadow>
          <boxGeometry args={[1.08, 0.022, 0.66]} />
          <meshStandardMaterial color="#357a66" roughness={0.80} />
        </mesh>
        <mesh position={[-0.02, 0.032, 0.06]} rotation={[0, 0.25, 0]}>
          <boxGeometry args={[0.32, 0.018, 0.25]} />
          <meshStandardMaterial color="#f6dc84" roughness={0.78} />
        </mesh>
        <mesh position={[0.38, 0.032, -0.04]} rotation={[0, -0.22, 0]}>
          <boxGeometry args={[0.30, 0.018, 0.24]} />
          <meshStandardMaterial color="#e07a5f" roughness={0.78} />
        </mesh>
        <mesh position={[0.20, 0.028, 0.22]} rotation={[0, 0.08, 0]}>
          <boxGeometry args={[0.66, 0.012, 0.05]} />
          <meshStandardMaterial color={theme.brassTrim} roughness={0.22} metalness={0.86} />
        </mesh>

        {/* 桌面左端 LED 透光临摹灯垫 */}
        <group position={[-0.56, 0.036, -0.04]} rotation={[0.14, 0.12, 0]}>
          <mesh castShadow>
            <boxGeometry args={[0.42, 0.026, 0.50]} />
            <meshStandardMaterial color={theme.woodBaseDark} roughness={0.45} />
          </mesh>
          <mesh position={[0, 0.016, 0]}>
            <boxGeometry args={[0.36, 0.01, 0.44]} />
            <meshStandardMaterial
              color="#fff8e7"
              emissive="#ffdca3"
              emissiveIntensity={isLit ? (isNight ? 0.95 : 0.48) : 0.18}
              roughness={0.35}
            />
          </mesh>
          <mesh position={[0, 0.024, 0]}>
            <boxGeometry args={[0.18, 0.008, 0.22]} />
            <meshStandardMaterial color="#e07a5f" roughness={0.75} />
          </mesh>
        </group>
      </group>

      <MiniatureWorker
        position={[-0.62, 0, 0.85]}
        rotationY={Math.PI}
        role="assets"
        shirtColor="#4a997a"
        status={stage.status}
        flowSpeed={stage.flowSpeed}
        paused={paused}
        reducedMotion={reducedMotion}
        isNight={isNight}
        celebrateKey={selected ? 'sel' : null}
        phaseOffset={2.1}
      />
    </group>
  );
}
