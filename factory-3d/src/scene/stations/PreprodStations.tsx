import type { FactoryStageView } from '../../data/types.ts';
import { MiniatureWorker } from '../MiniatureWorker.tsx';
import { GlbBookshelf, GlbDeskLamp, GlbPapercutTheatre } from '../models/GlbAssets.tsx';
import type { SceneThemePalette } from '../themePalette.ts';

interface PreprodStationProps {
  stage: FactoryStageView;
  theme: SceneThemePalette;
  paused: boolean;
  reducedMotion: boolean;
}

export function ResearchStationContent({
  stage,
  theme,
  paused,
  reducedMotion,
}: PreprodStationProps) {
  const isLit = stage.status === 'active' || stage.status === 'busy';
  const isNight = theme.mode === 'night';

  return (
    <group name="station-research">
      {/* 精装微缩文献书架 (.glb) */}
      <GlbBookshelf position={[-1.25, 0, -0.82]} scale={0.96} />

      {/* 调研资料桌 */}
      <group position={[0.45, 0, 0.08]}>
        <mesh position={[0, 0.42, 0]} castShadow receiveShadow>
          <boxGeometry args={[1.65, 0.1, 0.85]} />
          <meshStandardMaterial color={theme.deskWood} roughness={0.62} />
        </mesh>
        {[
          [-0.7, -0.32],
          [0.7, -0.32],
          [-0.7, 0.32],
          [0.7, 0.32],
        ].map(([lx, lz], idx) => (
          <mesh key={idx} position={[lx, 0.2, lz]} castShadow>
            <boxGeometry args={[0.08, 0.4, 0.08]} />
            <meshStandardMaterial color={theme.woodBaseDark} roughness={0.68} />
          </mesh>
        ))}
        {/* 摊开文献册 */}
        <mesh position={[-0.18, 0.5, 0.06]} rotation={[0, 0.18, 0]} castShadow>
          <boxGeometry args={[0.52, 0.05, 0.36]} />
          <meshStandardMaterial color={theme.paperCream} roughness={0.85} />
        </mesh>
        {/* 软木证据卡板 */}
        <mesh position={[0.48, 0.72, -0.22]} castShadow>
          <boxGeometry args={[0.56, 0.44, 0.05]} />
          <meshStandardMaterial color="#b98f61" roughness={0.88} />
        </mesh>
        <mesh position={[0.38, 0.78, -0.18]}>
          <boxGeometry args={[0.16, 0.12, 0.02]} />
          <meshStandardMaterial color="#f6dc84" roughness={0.85} />
        </mesh>
        <mesh position={[0.58, 0.68, -0.18]}>
          <boxGeometry args={[0.16, 0.12, 0.02]} />
          <meshStandardMaterial color="#9ad6c8" roughness={0.85} />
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
        shirtColor="#4a7fa8"
        status={stage.status}
        flowSpeed={stage.flowSpeed}
        paused={paused}
        reducedMotion={reducedMotion}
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
}: PreprodStationProps) {
  const isLit = stage.status === 'active' || stage.status === 'busy';
  const boardCards = [
    [-0.55, 0.18, '#e89973'],
    [0, 0.18, '#7ab8a3'],
    [0.55, 0.18, '#8ab0d1'],
    [-0.55, -0.18, '#e8d084'],
    [0, -0.18, '#c79bc9'],
    [0.55, -0.18, '#95c488'],
  ] as const;

  return (
    <group name="station-script">
      {/* 3×2 分镜挂墙 */}
      <group position={[0, 0.86, -0.9]}>
        <mesh castShadow>
          <boxGeometry args={[1.95, 0.92, 0.08]} />
          <meshStandardMaterial color={theme.woodBaseDark} roughness={0.62} />
        </mesh>
        <mesh position={[0, 0, 0.045]}>
          <boxGeometry args={[1.82, 0.8, 0.02]} />
          <meshStandardMaterial color={theme.paperCream} roughness={0.86} />
        </mesh>
        {boardCards.map(([cx, cy, col], i) => (
          <mesh key={i} position={[cx, cy, 0.068]}>
            <boxGeometry args={[0.42, 0.25, 0.02]} />
            <meshStandardMaterial color={col} roughness={0.82} />
          </mesh>
        ))}
      </group>

      {/* 双屏脚本编写桌 */}
      <group position={[-0.25, 0, 0.15]}>
        <mesh position={[0, 0.42, 0]} castShadow receiveShadow>
          <boxGeometry args={[1.85, 0.1, 0.84]} />
          <meshStandardMaterial color={theme.deskWood} roughness={0.62} />
        </mesh>
        <mesh position={[-0.36, 0.72, -0.18]} castShadow>
          <boxGeometry args={[0.66, 0.42, 0.05]} />
          <meshStandardMaterial
            color={theme.screenBg}
            emissive={isLit ? '#39c2b2' : '#1b2733'}
            emissiveIntensity={isLit ? 0.65 : 0.08}
            roughness={0.3}
          />
        </mesh>
        <mesh position={[0.38, 0.72, -0.18]} castShadow>
          <boxGeometry args={[0.66, 0.42, 0.05]} />
          <meshStandardMaterial
            color={theme.screenBg}
            emissive={isLit ? '#f0c36e' : '#1b2733'}
            emissiveIntensity={isLit ? 0.55 : 0.08}
            roughness={0.3}
          />
        </mesh>
        <GlbDeskLamp
          position={[-0.78, 0.47, 0.18]}
          rotationY={0.7}
          isLit={isLit}
          isNight={theme.mode === 'night'}
          scale={0.85}
        />
      </group>

      {/* 合规翡翠绿印章台 */}
      <group position={[1.25, 0, 0.2]}>
        <mesh position={[0, 0.34, 0]} castShadow receiveShadow>
          <boxGeometry args={[0.66, 0.68, 0.66]} />
          <meshStandardMaterial color={theme.stationPlinth} roughness={0.6} />
        </mesh>
        <mesh position={[0, 0.74, 0]} castShadow>
          <cylinderGeometry args={[0.16, 0.18, 0.14, 16]} />
          <meshStandardMaterial
            color="#10b981"
            emissive="#10b981"
            emissiveIntensity={isLit ? 0.6 : 0.2}
            roughness={0.32}
          />
        </mesh>
      </group>

      <MiniatureWorker
        position={[-0.25, 0, 0.85]}
        rotationY={Math.PI}
        shirtColor="#d97b59"
        status={stage.status}
        flowSpeed={stage.flowSpeed}
        paused={paused}
        reducedMotion={reducedMotion}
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
}: PreprodStationProps) {
  const isLit = stage.status === 'active' || stage.status === 'busy';

  return (
    <group name="station-assets">
      {/* 招牌微缩立体纸艺剧场展柜 (.glb) — 面向等距相机无遮挡 */}
      <GlbPapercutTheatre position={[0.92, 0, -0.52]} rotationY={-0.42} scale={1.14} />

      {/* 手工绿色切割垫工作桌 */}
      <group position={[-0.68, 0, 0.15]}>
        <mesh position={[0, 0.42, 0]} castShadow receiveShadow>
          <boxGeometry args={[1.7, 0.1, 0.92]} />
          <meshStandardMaterial color={theme.deskWood} roughness={0.62} />
        </mesh>
        <mesh position={[0, 0.48, 0]} receiveShadow>
          <boxGeometry args={[1.38, 0.025, 0.72]} />
          <meshStandardMaterial color="#3d856f" roughness={0.85} />
        </mesh>
        {/* 散落的彩色剪纸层 */}
        <mesh position={[-0.25, 0.51, 0.05]} rotation={[0, 0.25, 0]}>
          <boxGeometry args={[0.35, 0.02, 0.28]} />
          <meshStandardMaterial color="#f6dc84" roughness={0.84} />
        </mesh>
        <mesh position={[0.25, 0.51, -0.05]} rotation={[0, -0.22, 0]}>
          <boxGeometry args={[0.32, 0.02, 0.26]} />
          <meshStandardMaterial color="#e07a5f" roughness={0.84} />
        </mesh>
      </group>

      {/* 前后对照灯箱（移至左后方，把 C 位彻底让给纸艺剧场） */}
      <group position={[-1.28, 0, -0.78]} rotation={[0, 0.28, 0]}>
        <mesh position={[0, 0.38, 0]} castShadow>
          <boxGeometry args={[0.64, 0.5, 0.11]} />
          <meshStandardMaterial
            color="#fff8ea"
            emissive="#ffe2b0"
            emissiveIntensity={isLit ? 0.72 : 0.22}
            roughness={0.38}
          />
        </mesh>
        <mesh position={[0, 0.38, 0.062]}>
          <boxGeometry args={[0.024, 0.46, 0.02]} />
          <meshStandardMaterial color="#6e5a44" roughness={0.6} />
        </mesh>
      </group>

      <MiniatureWorker
        position={[-0.65, 0, 0.85]}
        rotationY={Math.PI}
        shirtColor="#4a997a"
        status={stage.status}
        flowSpeed={stage.flowSpeed}
        paused={paused}
        reducedMotion={reducedMotion}
        phaseOffset={2.1}
      />
    </group>
  );
}
