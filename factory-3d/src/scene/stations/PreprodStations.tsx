import { useRef } from 'react';
import { useFrame } from '@react-three/fiber';
import * as THREE from 'three';
import type { FactoryStageView } from '../../data/types.ts';
import { MiniatureWorker } from '../MiniatureWorker.tsx';
import { GlbBookshelf, GlbDeskLamp, GlbPapercutTheatre } from '../models/GlbAssets.tsx';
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
      {/* 精装微缩文献书架 (.glb) */}
      <GlbBookshelf position={[-1.25, 0, -0.82]} scale={0.96} />

      {/* 调研资料桌 */}
      <group position={[0.45, 0, 0.08]}>
        <mesh position={[0, 0.42, 0]} castShadow receiveShadow>
          <boxGeometry args={[1.65, 0.1, 0.85]} />
          <meshStandardMaterial color={theme.deskWood} roughness={0.56} />
        </mesh>
        {[
          [-0.7, -0.32],
          [0.7, -0.32],
          [-0.7, 0.32],
          [0.7, 0.32],
        ].map(([lx, lz], idx) => (
          <mesh key={idx} position={[lx, 0.2, lz]} castShadow>
            <boxGeometry args={[0.08, 0.4, 0.08]} />
            <meshStandardMaterial color={theme.woodBaseDark} roughness={0.65} />
          </mesh>
        ))}
        {/* 摊开文献册 + 自动翻页纸页 */}
        <group position={[-0.18, 0.5, 0.06]} rotation={[0, 0.18, 0]}>
          <mesh castShadow>
            <boxGeometry args={[0.52, 0.045, 0.36]} />
            <meshStandardMaterial color={theme.paperCream} roughness={0.82} />
          </mesh>
          <mesh ref={pageFlipRef} position={[0, 0.028, 0]}>
            <boxGeometry args={[0.24, 0.01, 0.33]} />
            <meshStandardMaterial color="#fffdf7" roughness={0.78} />
          </mesh>
        </group>
        {/* 黄铜放大镜微缩道具 */}
        <group position={[0.22, 0.485, 0.14]} rotation={[0, -0.45, 0]}>
          <mesh rotation={[-Math.PI / 2, 0, 0]}>
            <ringGeometry args={[0.055, 0.075, 16]} />
            <meshStandardMaterial color={theme.brassTrim} roughness={0.28} metalness={0.86} side={THREE.DoubleSide} />
          </mesh>
          <mesh position={[0, 0, 0.11]} rotation={[Math.PI / 2, 0, 0]}>
            <cylinderGeometry args={[0.012, 0.014, 0.1, 8]} />
            <meshStandardMaterial color={theme.woodBaseDark} roughness={0.55} />
          </mesh>
        </group>
        {/* 软木证据卡板 */}
        <mesh position={[0.48, 0.72, -0.22]} castShadow>
          <boxGeometry args={[0.56, 0.44, 0.05]} />
          <meshStandardMaterial color="#b98f61" roughness={0.86} />
        </mesh>
        <mesh position={[0.38, 0.78, -0.18]}>
          <boxGeometry args={[0.16, 0.12, 0.02]} />
          <meshStandardMaterial color="#f6dc84" roughness={0.82} />
        </mesh>
        <mesh position={[0.58, 0.68, -0.18]}>
          <boxGeometry args={[0.16, 0.12, 0.02]} />
          <meshStandardMaterial color="#9ad6c8" roughness={0.82} />
        </mesh>
        {/* 复古黄铜鹅颈台灯 (.glb) */}
        <GlbDeskLamp
          position={[-0.6, 0.47, -0.2]}
          rotationY={0.45}
          isLit={isLit}
          isNight={isNight}
          scale={0.95}
        />
      </group>

      <MiniatureWorker
        position={[0.35, 0, 0.8]}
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
    [-0.55, 0.18, '#e89973'],
    [0, 0.18, '#7ab8a3'],
    [0.55, 0.18, '#8ab0d1'],
    [-0.55, -0.18, '#e8d084'],
    [0, -0.18, '#c79bc9'],
    [0.55, -0.18, '#95c488'],
  ] as const;

  useFrame(({ clock }) => {
    const t = clock.getElapsedTime();
    if (stampHeadRef.current && stampRingRef.current) {
      if (isLit && !paused && !reducedMotion) {
        // Periodic "lift -> crisp stamp press -> rebound" cycle
        const period = (t * (0.55 + stage.flowSpeed * 0.25)) % 1;
        let y = 0.74;
        if (period < 0.25) {
          // Lift up anticipation
          y = 0.74 + (period / 0.25) * 0.15;
        } else if (period < 0.36) {
          // Fast stamp down!
          const p = (period - 0.25) / 0.11;
          y = 0.89 - p * 0.185;
        } else if (period < 0.62) {
          // Hold & rebound
          const p = (period - 0.36) / 0.26;
          y = 0.705 + p * 0.035;
        }
        stampHeadRef.current.position.y = y;

        // Expanding emerald stamp ripple right after impact (0.36..0.78)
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
      {/* 3×2 分镜挂墙 */}
      <group position={[0, 0.86, -0.9]}>
        <mesh castShadow>
          <boxGeometry args={[1.95, 0.92, 0.08]} />
          <meshStandardMaterial color={theme.woodBaseDark} roughness={0.58} />
        </mesh>
        <mesh position={[0, 0, 0.045]}>
          <boxGeometry args={[1.82, 0.8, 0.02]} />
          <meshStandardMaterial color={theme.paperCream} roughness={0.84} />
        </mesh>
        {boardCards.map(([cx, cy, col], i) => (
          <mesh key={i} position={[cx, cy, 0.068]}>
            <boxGeometry args={[0.42, 0.25, 0.02]} />
            <meshStandardMaterial color={col} roughness={0.78} />
          </mesh>
        ))}
      </group>

      {/* 双屏脚本编写桌 */}
      <group position={[-0.25, 0, 0.15]}>
        <mesh position={[0, 0.42, 0]} castShadow receiveShadow>
          <boxGeometry args={[1.85, 0.1, 0.84]} />
          <meshStandardMaterial color={theme.deskWood} roughness={0.56} />
        </mesh>
        {[
          [-0.8, -0.32],
          [0.8, -0.32],
          [-0.8, 0.32],
          [0.8, 0.32],
        ].map(([lx, lz], idx) => (
          <mesh key={idx} position={[lx, 0.2, lz]} castShadow>
            <boxGeometry args={[0.08, 0.4, 0.08]} />
            <meshStandardMaterial color={theme.woodBaseDark} roughness={0.65} />
          </mesh>
        ))}
        {/* 左屏 + 动态脚本行 */}
        <mesh position={[-0.36, 0.72, -0.18]} castShadow>
          <boxGeometry args={[0.66, 0.42, 0.05]} />
          <meshStandardMaterial
            color={theme.screenBg}
            emissive={isLit ? '#155e63' : '#1b2733'}
            emissiveIntensity={isLit ? 0.55 : 0.08}
            roughness={0.25}
          />
        </mesh>
        <mesh ref={cursorLineRef} position={[-0.38, 0.75, -0.148]}>
          <boxGeometry args={[0.44, 0.04, 0.01]} />
          <meshBasicMaterial color={isLit ? '#5eead4' : '#334155'} />
        </mesh>
        {/* 右屏 */}
        <mesh position={[0.38, 0.72, -0.18]} castShadow>
          <boxGeometry args={[0.66, 0.42, 0.05]} />
          <meshStandardMaterial
            color={theme.screenBg}
            emissive={isLit ? '#9a6b21' : '#1b2733'}
            emissiveIntensity={isLit ? 0.5 : 0.08}
            roughness={0.25}
          />
        </mesh>
        {/* 微缩机械键盘 */}
        <mesh position={[0.02, 0.48, 0.12]} castShadow>
          <boxGeometry args={[0.56, 0.026, 0.19]} />
          <meshStandardMaterial color={theme.wallTrim} roughness={0.5} />
        </mesh>
        <GlbDeskLamp
          position={[-0.78, 0.47, 0.18]}
          rotationY={0.7}
          isLit={isLit}
          isNight={isNight}
          scale={0.85}
        />
      </group>

      {/* 动态合规翡翠绿盖章台（蓄力抬起 → 盖戳 → 翡翠光环扩散） */}
      <group position={[1.25, 0, 0.2]}>
        <mesh position={[0, 0.34, 0]} castShadow receiveShadow>
          <boxGeometry args={[0.66, 0.68, 0.66]} />
          <meshStandardMaterial color={theme.stationPlinth} roughness={0.56} />
        </mesh>
        {/* 待盖章文稿纸 */}
        <mesh position={[0, 0.686, 0]}>
          <boxGeometry args={[0.42, 0.016, 0.46]} />
          <meshStandardMaterial color="#fff9ee" roughness={0.8} />
        </mesh>
        {/* 盖章光圈波纹 */}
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
        {/* 翡翠印章本体 + 黄铜握柄 */}
        <group ref={stampHeadRef} position={[0, 0.74, 0]}>
          <mesh castShadow>
            <cylinderGeometry args={[0.155, 0.175, 0.12, 18]} />
            <meshStandardMaterial
              color="#10b981"
              emissive="#10b981"
              emissiveIntensity={isLit ? 0.78 : 0.2}
              roughness={0.26}
            />
          </mesh>
          <mesh position={[0, 0.1, 0]} castShadow>
            <cylinderGeometry args={[0.055, 0.07, 0.12, 14]} />
            <meshStandardMaterial color={theme.brassTrim} roughness={0.28} metalness={0.86} />
          </mesh>
          <mesh position={[0, 0.17, 0]} castShadow>
            <sphereGeometry args={[0.068, 14, 12]} />
            <meshStandardMaterial color={theme.brassTrim} roughness={0.26} metalness={0.88} />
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
      {/* 招牌微缩立体纸艺剧场展柜 (.glb) — 五层独立视差与乌篷船动态戏台 */}
      <GlbPapercutTheatre
        position={[0.92, 0, -0.52]}
        rotationY={-0.42}
        scale={1.14}
        active={isLit}
        flowSpeed={stage.flowSpeed}
        paused={paused}
        reducedMotion={reducedMotion}
      />

      {/* 手工绿色切割垫工作桌 */}
      <group position={[-0.68, 0, 0.15]}>
        <mesh position={[0, 0.42, 0]} castShadow receiveShadow>
          <boxGeometry args={[1.7, 0.1, 0.92]} />
          <meshStandardMaterial color={theme.deskWood} roughness={0.56} />
        </mesh>
        {[
          [-0.72, -0.34],
          [0.72, -0.34],
          [-0.72, 0.34],
          [0.72, 0.34],
        ].map(([lx, lz], idx) => (
          <mesh key={idx} position={[lx, 0.2, lz]} castShadow>
            <boxGeometry args={[0.08, 0.4, 0.08]} />
            <meshStandardMaterial color={theme.woodBaseDark} roughness={0.65} />
          </mesh>
        ))}
        <mesh position={[0, 0.48, 0]} receiveShadow>
          <boxGeometry args={[1.38, 0.025, 0.72]} />
          <meshStandardMaterial color="#3d856f" roughness={0.82} />
        </mesh>
        {/* 散落的彩色剪纸层 + 黄铜钢尺 */}
        <mesh position={[-0.25, 0.51, 0.05]} rotation={[0, 0.25, 0]}>
          <boxGeometry args={[0.35, 0.02, 0.28]} />
          <meshStandardMaterial color="#f6dc84" roughness={0.8} />
        </mesh>
        <mesh position={[0.25, 0.51, -0.05]} rotation={[0, -0.22, 0]}>
          <boxGeometry args={[0.32, 0.02, 0.26]} />
          <meshStandardMaterial color="#e07a5f" roughness={0.8} />
        </mesh>
        <mesh position={[0.05, 0.505, 0.22]} rotation={[0, 0.08, 0]}>
          <boxGeometry args={[0.72, 0.012, 0.055]} />
          <meshStandardMaterial color={theme.brassTrim} roughness={0.28} metalness={0.86} />
        </mesh>
      </group>

      {/* 胡桃木边框透光临摹灯箱（带双色微缩剪纸样稿） */}
      <group position={[-1.28, 0, -0.78]} rotation={[0, 0.28, 0]}>
        <mesh position={[0, 0.38, -0.01]} castShadow>
          <boxGeometry args={[0.72, 0.58, 0.1]} />
          <meshStandardMaterial color={theme.woodBaseDark} roughness={0.55} />
        </mesh>
        <mesh position={[0, 0.38, 0.045]}>
          <boxGeometry args={[0.6, 0.46, 0.02]} />
          <meshStandardMaterial
            color="#fff6e0"
            emissive="#ffdca3"
            emissiveIntensity={isLit ? (isNight ? 0.95 : 0.45) : 0.18}
            roughness={0.4}
          />
        </mesh>
        <mesh position={[-0.14, 0.36, 0.06]}>
          <boxGeometry args={[0.18, 0.22, 0.015]} />
          <meshStandardMaterial color="#e07a5f" roughness={0.78} />
        </mesh>
        <mesh position={[0.15, 0.4, 0.06]}>
          <boxGeometry args={[0.16, 0.18, 0.015]} />
          <meshStandardMaterial color="#3d9a8b" roughness={0.78} />
        </mesh>
        <mesh position={[0, 0.38, 0.062]}>
          <boxGeometry args={[0.022, 0.46, 0.02]} />
          <meshStandardMaterial color={theme.woodFrame} roughness={0.58} />
        </mesh>
      </group>

      <MiniatureWorker
        position={[-0.65, 0, 0.85]}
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
