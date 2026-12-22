import { useMemo, useRef } from 'react';
import { useFrame } from '@react-three/fiber';
import * as THREE from 'three';
import type {
  AccountSyncSummary,
  FactoryStageView,
  PublishPulseEvent,
} from '../../data/types.ts';
import { MiniatureWorker } from '../MiniatureWorker.tsx';
import {
  GlbGpuTower,
  GlbPublishTerminal,
  GlbStudioMic,
} from '../models/GlbAssets.tsx';
import { PublishBubbleStream } from '../PublishBubbleStream.tsx';
import { STATUS_COLORS, type SceneThemePalette } from '../themePalette.ts';

interface ProdStationProps {
  stage: FactoryStageView;
  theme: SceneThemePalette;
  paused: boolean;
  reducedMotion: boolean;
}

export function AudioStationContent({
  stage,
  theme,
  paused,
  reducedMotion,
}: ProdStationProps) {
  const barRefs = useRef<Array<THREE.Mesh | null>>([]);
  const isLit = stage.status === 'active' || stage.status === 'busy';

  useFrame(({ clock }) => {
    const t = clock.getElapsedTime();
    barRefs.current.forEach((m, i) => {
      if (!m) return;
      const h =
        isLit && !paused && !reducedMotion
          ? 0.25 + Math.abs(Math.sin(t * (3.2 + stage.flowSpeed * 2.1) + i * 1.1)) * 0.55
          : 0.14;
      m.scale.y = h;
      m.position.y = 0.24 + h * 0.22;
    });
  });

  return (
    <group name="station-audio">
      {/* 迷你玻璃隔音录音棚 */}
      <group position={[0, 0, -0.15]}>
        <mesh position={[0, 0.72, -0.68]} castShadow>
          <boxGeometry args={[1.65, 1.44, 0.12]} />
          <meshStandardMaterial color="#3c4c5e" roughness={0.75} />
        </mesh>
        <mesh position={[-0.78, 0.72, 0]} castShadow>
          <boxGeometry args={[0.1, 1.44, 1.38]} />
          <meshStandardMaterial
            color="#a9d1e8"
            transparent
            opacity={0.34}
            roughness={0.12}
          />
        </mesh>
        <mesh position={[0.78, 0.72, 0]} castShadow>
          <boxGeometry args={[0.1, 1.44, 1.38]} />
          <meshStandardMaterial
            color="#a9d1e8"
            transparent
            opacity={0.34}
            roughness={0.12}
          />
        </mesh>
        <mesh position={[0, 1.45, 0]} castShadow>
          <boxGeometry args={[1.72, 0.09, 1.48]} />
          <meshStandardMaterial color={theme.woodFrame} roughness={0.55} />
        </mesh>

        {/* 播音室大振膜电容麦 (.glb) */}
        <GlbStudioMic position={[0, 0, 0.12]} scale={0.95} />

        {/* 3 根跳动声波柱 */}
        {[-0.36, 0, 0.36].map((bx, i) => (
          <mesh
            key={i}
            ref={(el) => {
              barRefs.current[i] = el;
            }}
            position={[bx, 0.45, -0.56]}
          >
            <boxGeometry args={[0.18, 0.44, 0.06]} />
            <meshStandardMaterial
              color={isLit ? '#10b981' : '#586d80'}
              emissive={isLit ? '#34d399' : '#2b3947'}
              emissiveIntensity={isLit ? 1.1 : 0.1}
            />
          </mesh>
        ))}
      </group>

      <MiniatureWorker
        position={[0, 0, 0.78]}
        rotationY={Math.PI}
        shirtColor="#3f6e94"
        hasHeadset
        status={stage.status}
        flowSpeed={stage.flowSpeed}
        paused={paused}
        reducedMotion={reducedMotion}
        phaseOffset={0.9}
      />
    </group>
  );
}

export function SrtStationContent({
  stage,
  theme,
  paused,
  reducedMotion,
}: ProdStationProps) {
  const playheadRef = useRef<THREE.Mesh>(null);
  const isLit = stage.status === 'active' || stage.status === 'busy';

  useFrame(({ clock }) => {
    if (!playheadRef.current) return;
    if (isLit && !paused && !reducedMotion) {
      playheadRef.current.position.x =
        Math.sin(clock.getElapsedTime() * (1.2 + stage.flowSpeed)) * 0.6;
    } else {
      playheadRef.current.position.x = 0;
    }
  });

  return (
    <group name="station-srt">
      {/* 字幕时间轴校对台 */}
      <mesh position={[0, 0.42, -0.05]} castShadow receiveShadow>
        <boxGeometry args={[1.82, 0.12, 0.9]} />
        <meshStandardMaterial color={theme.deskWood} roughness={0.62} />
      </mesh>
      <mesh position={[0, 0.86, -0.34]} castShadow>
        <boxGeometry args={[1.56, 0.66, 0.08]} />
        <meshStandardMaterial color={theme.screenBg} roughness={0.3} />
      </mesh>
      {/* 双轨波形条 */}
      <mesh position={[0, 0.94, -0.29]}>
        <boxGeometry args={[1.32, 0.1, 0.02]} />
        <meshStandardMaterial
          color={isLit ? '#34d399' : '#4a6073'}
          emissive={isLit ? '#10b981' : '#000000'}
          emissiveIntensity={isLit ? 0.8 : 0}
        />
      </mesh>
      <mesh position={[0, 0.76, -0.29]}>
        <boxGeometry args={[1.22, 0.09, 0.02]} />
        <meshStandardMaterial
          color={isLit ? '#60a5fa' : '#405060'}
          emissive={isLit ? '#3b82f6' : '#000000'}
          emissiveIntensity={isLit ? 0.7 : 0}
        />
      </mesh>
      {/* 移动节拍游标 */}
      <mesh ref={playheadRef} position={[0, 0.86, -0.275]}>
        <boxGeometry args={[0.04, 0.5, 0.03]} />
        <meshStandardMaterial
          color="#fbbf24"
          emissive="#f59e0b"
          emissiveIntensity={isLit ? 1.4 : 0.25}
        />
      </mesh>

      <MiniatureWorker
        position={[0.1, 0, 0.78]}
        rotationY={Math.PI}
        shirtColor="#6a72b5"
        status={stage.status}
        flowSpeed={stage.flowSpeed}
        paused={paused}
        reducedMotion={reducedMotion}
        phaseOffset={1.6}
      />
    </group>
  );
}

export function VideoStationContent({
  stage,
  paused,
  reducedMotion,
}: ProdStationProps) {
  const fanRefs = useRef<Array<THREE.Mesh | null>>([]);
  // 取前 3 个主力渲染节点（ws-m5 / ws-4090 / ws-3090）映射到 3 台实体机柜
  const racks = useMemo(() => {
    const ws = stage.workstations.slice(0, 3);
    while (ws.length < 3) {
      ws.push({
        id: `empty-${ws.length}`,
        name: '备用机柜',
        role: '扩展槽',
        status: 'idle',
        loadPct: 0,
        detail: '待命',
        slotsUsed: 0,
        slotsTotal: 1,
      });
    }
    return ws;
  }, [stage.workstations]);

  useFrame((_, rawDelta) => {
    const dt = Math.min(rawDelta, 0.05);
    fanRefs.current.forEach((fan, idx) => {
      if (!fan) return;
      const r = racks[idx];
      if (!r || r.status === 'idle' || paused || reducedMotion) return;
      const spd = r.status === 'busy' ? 11 : 6.2;
      fan.rotation.y += dt * spd;
    });
  });

  return (
    <group name="station-video">
      {racks.map((rack, idx) => {
        const x = (idx - 1) * 0.82;
        const stCol = STATUS_COLORS[rack.status];
        const isOn = rack.status === 'active' || rack.status === 'busy';
        return (
          <group key={rack.id} position={[x, 0, -0.05]}>
            {/* 精雕 GPU / 工作站渲染塔机 (.glb) */}
            <GlbGpuTower position={[0, 0, 0]} />
            {/* 机柜前缘指示灯条 */}
            <mesh position={[0, 1.18, 0.43]}>
              <boxGeometry args={[0.42, 0.065, 0.02]} />
              <meshStandardMaterial
                color={stCol.main}
                emissive={stCol.glow}
                emissiveIntensity={isOn ? 1.55 : 0.15}
              />
            </mesh>
            {/* 负载条格 */}
            {[0.58, 0.78, 0.98].map((ly, li) => (
              <mesh key={li} position={[0, ly, 0.43]}>
                <boxGeometry args={[0.4, 0.075, 0.02]} />
                <meshStandardMaterial
                  color={isOn && rack.loadPct >= (li + 1) * 28 ? stCol.glow : '#28313e'}
                  emissive={isOn && rack.loadPct >= (li + 1) * 28 ? stCol.main : '#000000'}
                  emissiveIntensity={isOn ? 0.9 : 0}
                />
              </mesh>
            ))}
            {/* 顶置散热风扇（对齐塔机顶部风道环 Z=1.40） */}
            <mesh
              ref={(el) => {
                fanRefs.current[idx] = el;
              }}
              position={[0, 1.43, 0]}
            >
              <boxGeometry args={[0.38, 0.035, 0.09]} />
              <meshStandardMaterial color="#b6c2cf" roughness={0.32} metalness={0.7} />
            </mesh>
            <mesh position={[0, 1.41, 0]}>
              <cylinderGeometry args={[0.2, 0.2, 0.02, 16]} />
              <meshStandardMaterial color="#1f2730" roughness={0.6} />
            </mesh>
          </group>
        );
      })}

      <MiniatureWorker
        position={[0.85, 0, 0.82]}
        rotationY={Math.PI + 0.35}
        shirtColor="#d9943d"
        status={stage.status}
        flowSpeed={stage.flowSpeed}
        paused={paused}
        reducedMotion={reducedMotion}
        phaseOffset={2.6}
      />
    </group>
  );
}

export function CoverStationContent({
  stage,
  theme,
  paused,
  reducedMotion,
}: ProdStationProps) {
  const scannerRef = useRef<THREE.Mesh>(null);
  const isLit = stage.status === 'active' || stage.status === 'busy';

  useFrame(({ clock }) => {
    if (!scannerRef.current) return;
    if (isLit && !paused && !reducedMotion) {
      scannerRef.current.position.y =
        0.5 + Math.sin(clock.getElapsedTime() * 2.8) * 0.32;
    } else {
      scannerRef.current.position.y = 0.52;
    }
  });

  return (
    <group name="station-cover">
      {/* 光学质检扫描拱门 */}
      <group position={[-0.58, 0, 0.05]}>
        <mesh position={[-0.4, 0.56, 0]} castShadow>
          <boxGeometry args={[0.14, 1.12, 0.56]} />
          <meshStandardMaterial color="#49596b" roughness={0.45} />
        </mesh>
        <mesh position={[0.4, 0.56, 0]} castShadow>
          <boxGeometry args={[0.14, 1.12, 0.56]} />
          <meshStandardMaterial color="#49596b" roughness={0.45} />
        </mesh>
        <mesh position={[0, 1.1, 0]} castShadow>
          <boxGeometry args={[0.96, 0.16, 0.6]} />
          <meshStandardMaterial color={theme.woodFrame} roughness={0.5} />
        </mesh>
        {/* 扫光片 */}
        <mesh ref={scannerRef} position={[0, 0.52, 0]}>
          <boxGeometry args={[0.64, 0.03, 0.42]} />
          <meshStandardMaterial
            color="#34d399"
            emissive="#10b981"
            emissiveIntensity={isLit ? 1.45 : 0.25}
            transparent
            opacity={isLit ? 0.8 : 0.25}
          />
        </mesh>
      </group>

      {/* 4 盘位微缩 NAS 档案阵列 */}
      <group position={[0.62, 0, -0.05]}>
        <mesh position={[0, 0.68, 0]} castShadow receiveShadow>
          <boxGeometry args={[0.92, 1.36, 0.82]} />
          <meshStandardMaterial color="#324050" roughness={0.46} metalness={0.3} />
        </mesh>
        {[0.28, 0.54, 0.8, 1.06].map((by, i) => (
          <group key={i} position={[0, by, 0.42]}>
            <mesh>
              <boxGeometry args={[0.7, 0.16, 0.03]} />
              <meshStandardMaterial color="#4b5e73" roughness={0.5} />
            </mesh>
            <mesh position={[0.24, 0, 0.02]}>
              <sphereGeometry args={[0.032, 8, 8]} />
              <meshStandardMaterial
                color={i === 0 ? '#10b981' : '#3b82f6'}
                emissive={i === 0 ? '#10b981' : '#60a5fa'}
                emissiveIntensity={theme.mode === 'night' ? 1.5 : 0.8}
              />
            </mesh>
          </group>
        ))}
      </group>

      <MiniatureWorker
        position={[-0.55, 0, 0.82]}
        rotationY={Math.PI}
        shirtColor="#4d8b7d"
        status={stage.status}
        flowSpeed={stage.flowSpeed}
        paused={paused}
        reducedMotion={reducedMotion}
        phaseOffset={3.1}
      />
    </group>
  );
}

function createCounterBoardTexture(rate: number, pending: number, isDark: boolean): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = 256;
  canvas.height = 112;
  const ctx = canvas.getContext('2d');
  if (ctx) {
    ctx.fillStyle = isDark ? '#141a22' : '#242e3b';
    ctx.beginPath();
    ctx.roundRect(4, 4, 248, 104, 10);
    ctx.fill();
    ctx.strokeStyle = '#caa256';
    ctx.lineWidth = 3;
    ctx.stroke();

    ctx.fillStyle = '#34d399';
    ctx.font = '700 34px "PingFang SC", system-ui, sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(rate > 0 ? `${rate.toFixed(1)} /时` : '待命中', 128, 42);

    ctx.fillStyle = '#d6cfc2';
    ctx.font = '500 22px "PingFang SC", system-ui, sans-serif';
    ctx.fillText(`待发 ${pending} 集`, 128, 80);
  }
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

interface PublishStationProps extends ProdStationProps {
  accounts: AccountSyncSummary[];
  ratePerHour: number;
  pendingCount: number;
  recentPulses: PublishPulseEvent[];
  latestAckId: string | null;
}

export function PublishStationContent({
  stage,
  theme,
  paused,
  reducedMotion,
  accounts,
  ratePerHour,
  pendingCount,
  recentPulses,
  latestAckId,
}: PublishStationProps) {
  const isLit = stage.status === 'active' || stage.status === 'busy';
  const isNight = theme.mode === 'night';
  const boardTex = useMemo(
    () => createCounterBoardTexture(ratePerHour, pendingCount, isNight),
    [ratePerHour, pendingCount, isNight],
  );

  const leftCol = accounts[0]?.accentColor ?? '#d96b4e';
  const rightCol = accounts[1]?.accentColor ?? '#4a7fa8';

  return (
    <group name="station-publish">
      {/* 双通道并列精雕发报控制台 (.glb) */}
      {[-0.72, 0.72].map((px, i) => {
        const chCol = i === 0 ? leftCol : rightCol;
        const chActive = isLit && (stage.workstations[i]?.status !== 'idle' || i === 0);
        return (
          <GlbPublishTerminal
            key={i}
            position={[px, 0, -0.05]}
            accentColor={chCol}
            active={chActive}
            isNight={isNight}
            scale={0.96}
          />
        );
      })}

      {/* 实时飘出刚完成集数的 3D 气泡流 */}
      <PublishBubbleStream
        active={isLit}
        flowSpeed={stage.flowSpeed}
        paused={paused}
        reducedMotion={reducedMotion}
        theme={theme}
        pulses={recentPulses}
        latestAckId={latestAckId}
      />

      {/* 迷你翻牌吞吐屏 */}
      <group position={[0, 1.18, 0.44]}>
        <mesh castShadow>
          <boxGeometry args={[1.3, 0.62, 0.08]} />
          <meshStandardMaterial color={theme.brassTrim} roughness={0.4} metalness={0.7} />
        </mesh>
        <mesh position={[0, 0, 0.046]}>
          <planeGeometry args={[1.22, 0.54]} />
          <meshBasicMaterial map={boardTex} />
        </mesh>
      </group>

      <MiniatureWorker
        position={[-0.72, 0, 0.88]}
        rotationY={Math.PI}
        shirtColor={leftCol}
        hasHeadset
        status={stage.status}
        flowSpeed={stage.flowSpeed}
        paused={paused}
        reducedMotion={reducedMotion}
        phaseOffset={0.2}
      />
      <MiniatureWorker
        position={[0.72, 0, 0.88]}
        rotationY={Math.PI}
        shirtColor={rightCol}
        hasHeadset
        status={stage.status}
        flowSpeed={stage.flowSpeed}
        paused={paused}
        reducedMotion={reducedMotion}
        phaseOffset={1.9}
      />
    </group>
  );
}
