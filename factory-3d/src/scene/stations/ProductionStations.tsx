import { useEffect, useMemo, useRef } from 'react';
import { useFrame } from '@react-three/fiber';
import * as THREE from 'three';
import type {
  AccountSyncSummary,
  FactoryStageView,
  PublishPulseEvent,
} from '../../data/types.ts';
import { MiniatureWorker } from '../MiniatureWorker.tsx';
import {
  GlbAudioBooth,
  GlbGpuTower,
  GlbPublishTerminal,
  GlbSrtConsole,
  GlbStudioMic,
  GlbVaultNasScanner,
} from '../models/GlbAssets.tsx';
import { PublishBubbleStream } from '../PublishBubbleStream.tsx';
import { STATUS_COLORS, type SceneThemePalette } from '../themePalette.ts';

interface ProdStationProps {
  stage: FactoryStageView;
  theme: SceneThemePalette;
  paused: boolean;
  reducedMotion: boolean;
  selected?: boolean;
}

export function AudioStationContent({
  stage,
  theme,
  paused,
  reducedMotion,
  selected = false,
}: ProdStationProps) {
  const barRefs = useRef<Array<THREE.Mesh | null>>([]);
  const onAirRef = useRef<THREE.MeshStandardMaterial>(null);
  const isLit = stage.status === 'active' || stage.status === 'busy';
  const isNight = theme.mode === 'night';

  useFrame(({ clock }) => {
    const t = clock.getElapsedTime();
    barRefs.current.forEach((m, i) => {
      if (!m) return;
      const h =
        isLit && !paused && !reducedMotion
          ? 0.22 +
            Math.abs(
              Math.sin(t * (3.4 + stage.flowSpeed * 2.2) + i * 0.92) *
                Math.cos(t * 1.7 + i * 0.5),
            ) *
              0.72
          : 0.14;
      m.scale.y = h;
      m.position.y = 0.28 + h * 0.24;
    });
    if (onAirRef.current) {
      onAirRef.current.emissiveIntensity =
        isLit && !paused && !reducedMotion
          ? 1.15 + Math.sin(t * 3.2) * 0.45
          : isLit
            ? 1.0
            : 0.12;
    }
  });

  return (
    <group name="station-audio">
      {/* CC0 建筑声学木格栅录音棚 + 超白光学石英玻璃侧窗（彻底杜绝发雾蓝灰半透明塑料感） */}
      <group position={[0, 0, -0.15]}>
        <GlbAudioBooth />

        {[-0.805, 0.805].map((gx, gi) => (
          <mesh key={gi} position={[gx, 0.79, 0]}>
            <boxGeometry args={[0.026, 1.24, 1.22]} />
            <meshPhysicalMaterial
              color="#ffffff"
              transmission={0.92}
              opacity={1}
              transparent
              roughness={0.05}
              ior={1.48}
              thickness={0.08}
              envMapIntensity={1.25}
              depthWrite={false}
            />
          </mesh>
        ))}

        {/* 门楣 ON-AIR 录音状态指示灯 */}
        <mesh position={[0, 1.49, 0.77]}>
          <boxGeometry args={[0.46, 0.10, 0.055]} />
          <meshStandardMaterial
            ref={onAirRef}
            color={isLit ? '#fb7185' : '#475569'}
            emissive={isLit ? '#f43f5e' : '#000000'}
            emissiveIntensity={isLit ? 1.2 : 0.1}
            roughness={0.22}
          />
        </mesh>

        {/* 播音室大振膜电容麦 (.glb) */}
        <GlbStudioMic position={[0, 0.05, 0.12]} scale={0.95} />

        {/* 5 根多频段跳动声波频谱柱 */}
        {[-0.48, -0.24, 0, 0.24, 0.48].map((bx, i) => (
          <mesh
            key={i}
            ref={(el) => {
              barRefs.current[i] = el;
            }}
            position={[bx, 0.48, -0.54]}
          >
            <boxGeometry args={[0.12, 0.48, 0.048]} />
            <meshStandardMaterial
              color={isLit ? (i % 2 === 0 ? '#10b981' : '#38bdf8') : '#586d80'}
              emissive={isLit ? (i % 2 === 0 ? '#34d399' : '#38bdf8') : '#2b3947'}
              emissiveIntensity={isLit ? 1.25 : 0.1}
            />
          </mesh>
        ))}
      </group>

      <MiniatureWorker
        position={[0, 0, 0.78]}
        rotationY={Math.PI}
        role="audio"
        shirtColor="#3f6e94"
        hasHeadset
        status={stage.status}
        flowSpeed={stage.flowSpeed}
        paused={paused}
        reducedMotion={reducedMotion}
        isNight={isNight}
        celebrateKey={selected ? 'sel' : null}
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
  selected = false,
}: ProdStationProps) {
  const playheadRef = useRef<THREE.Mesh>(null);
  const isLit = stage.status === 'active' || stage.status === 'busy';
  const isNight = theme.mode === 'night';

  useFrame(({ clock }) => {
    if (!playheadRef.current) return;
    if (isLit && !paused && !reducedMotion) {
      playheadRef.current.position.x =
        Math.sin(clock.getElapsedTime() * (1.2 + stage.flowSpeed)) * 0.56;
    } else {
      playheadRef.current.position.x = 0;
    }
  });

  return (
    <group name="station-srt">
      {/* CC0 Kenney 办公桌 + 带支架超宽字幕校对大屏 + 人体工学转椅 + 钛银飞梭控台 (.glb) */}
      <GlbSrtConsole />

      {/* 紧贴 Kenney 超宽屏黑曜石玻璃面 (z = -0.309) 的双轨词界字幕条与扫动节拍游标 */}
      {[-0.42, -0.06, 0.34].map((sx, idx) => (
        <mesh key={`sub-a-${idx}`} position={[sx, 0.94, -0.296]}>
          <boxGeometry args={[idx === 1 ? 0.34 : 0.26, 0.075, 0.012]} />
          <meshStandardMaterial
            color={isLit ? '#34d399' : '#4a6073'}
            emissive={isLit ? '#10b981' : '#000000'}
            emissiveIntensity={isLit ? 0.95 : 0}
          />
        </mesh>
      ))}
      {[-0.36, 0.05, 0.40].map((sx, idx) => (
        <mesh key={`sub-b-${idx}`} position={[sx, 0.77, -0.296]}>
          <boxGeometry args={[idx === 0 ? 0.36 : 0.25, 0.072, 0.012]} />
          <meshStandardMaterial
            color={isLit ? '#60a5fa' : '#405060'}
            emissive={isLit ? '#3b82f6' : '#000000'}
            emissiveIntensity={isLit ? 0.85 : 0}
          />
        </mesh>
      ))}
      <mesh ref={playheadRef} position={[0, 0.855, -0.286]}>
        <boxGeometry args={[0.036, 0.44, 0.018]} />
        <meshStandardMaterial
          color="#fbbf24"
          emissive="#f59e0b"
          emissiveIntensity={isLit ? 1.65 : 0.25}
        />
      </mesh>

      <MiniatureWorker
        position={[0.14, 0, 0.78]}
        rotationY={Math.PI}
        role="srt"
        shirtColor="#6a72b5"
        status={stage.status}
        flowSpeed={stage.flowSpeed}
        paused={paused}
        reducedMotion={reducedMotion}
        isNight={isNight}
        celebrateKey={selected ? 'sel' : null}
        phaseOffset={1.6}
      />
    </group>
  );
}

export function VideoStationContent({
  stage,
  theme,
  paused,
  reducedMotion,
  selected = false,
}: ProdStationProps) {
  const isNight = theme.mode === 'night';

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

  return (
    <group name="station-video">
      {racks.map((rack, idx) => {
        const x = (idx - 1) * 0.82;
        const stCol = STATUS_COLORS[rack.status];
        const isOn = rack.status === 'active' || rack.status === 'busy';
        return (
          <group key={rack.id} position={[x, 0, -0.05]}>
            {/* CC0 模块化刀片液冷渲染塔 (.glb，内置 6 叶精雕涡轮 TowerRotor 旋转节点) */}
            <GlbGpuTower
              position={[0, 0, 0]}
              active={isOn}
              busy={rack.status === 'busy'}
              paused={paused}
              reducedMotion={reducedMotion}
            />
            {/* 机柜前缘指示灯条 */}
            <mesh position={[0, 1.18, 0.415]}>
              <boxGeometry args={[0.40, 0.06, 0.016]} />
              <meshStandardMaterial
                color={stCol.main}
                emissive={stCol.glow}
                emissiveIntensity={isOn ? 1.7 : 0.15}
              />
            </mesh>
            {/* 负载条格 */}
            {[0.62, 0.80, 0.98].map((ly, li) => (
              <mesh key={li} position={[0, ly, 0.415]}>
                <boxGeometry args={[0.38, 0.068, 0.016]} />
                <meshStandardMaterial
                  color={isOn && rack.loadPct >= (li + 1) * 28 ? stCol.glow : '#28313e'}
                  emissive={isOn && rack.loadPct >= (li + 1) * 28 ? stCol.main : '#000000'}
                  emissiveIntensity={isOn ? 1.1 : 0}
                />
              </mesh>
            ))}
          </group>
        );
      })}

      <MiniatureWorker
        position={[0.45, 0, 0.84]}
        rotationY={Math.PI}
        role="video"
        shirtColor="#d9943d"
        status={stage.status}
        flowSpeed={stage.flowSpeed}
        paused={paused}
        reducedMotion={reducedMotion}
        isNight={isNight}
        celebrateKey={selected ? 'sel' : null}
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
  selected = false,
}: ProdStationProps) {
  const scannerRef = useRef<THREE.Mesh>(null);
  const ledRefs = useRef<Array<THREE.MeshStandardMaterial | null>>([]);
  const isLit = stage.status === 'active' || stage.status === 'busy';
  const isNight = theme.mode === 'night';

  useFrame(({ clock }) => {
    const t = clock.getElapsedTime();
    if (scannerRef.current) {
      if (isLit && !paused && !reducedMotion) {
        scannerRef.current.position.y = 0.54 + Math.sin(t * 2.8) * 0.34;
      } else {
        scannerRef.current.position.y = 0.56;
      }
    }
    ledRefs.current.forEach((mat, idx) => {
      if (!mat) return;
      if (!paused && !reducedMotion && isLit) {
        const wave = Math.sin(t * (9.5 + idx * 3.7) + idx * 2.1);
        mat.emissiveIntensity = wave > -0.15 ? (isNight ? 2.1 : 1.15) : 0.22;
      } else {
        mat.emissiveIntensity = isNight ? 1.2 : 0.65;
      }
    });
  });

  return (
    <group name="station-cover">
      {/* CC0 KayKit 精密光学质检扫描龙门架 + 4 盘位热插拔阵列机柜 (.glb) */}
      <GlbVaultNasScanner />

      {/* 龙门架内腔动态翡翠扫描幕帘 */}
      <group position={[-0.58, 0, 0.05]}>
        <mesh position={[0, 0.56, 0]}>
          <planeGeometry args={[0.64, 0.94]} />
          <meshBasicMaterial
            color="#34d399"
            transparent
            opacity={isLit ? 0.12 : 0.03}
            side={THREE.DoubleSide}
            depthWrite={false}
          />
        </mesh>
        <mesh ref={scannerRef} position={[0, 0.56, 0]}>
          <boxGeometry args={[0.64, 0.03, 0.44]} />
          <meshStandardMaterial
            color="#34d399"
            emissive="#10b981"
            emissiveIntensity={isLit ? 1.75 : 0.25}
            transparent
            opacity={isLit ? 0.86 : 0.25}
          />
        </mesh>
      </group>

      {/* 4 层 KayKit 热插拔存储仓前面板真实 IOPS 读写高频闪灯 */}
      {[0.285, 0.545, 0.805, 1.065].map((by, i) => (
        <mesh key={i} position={[0.86, by, 0.366]}>
          <sphereGeometry args={[0.03, 12, 12]} />
          <meshStandardMaterial
            ref={(el) => {
              ledRefs.current[i] = el;
            }}
            color={i === 0 ? '#10b981' : '#38bdf8'}
            emissive={i === 0 ? '#10b981' : '#60a5fa'}
            emissiveIntensity={isNight ? 1.6 : 0.85}
          />
        </mesh>
      ))}

      <MiniatureWorker
        position={[-0.55, 0, 0.82]}
        rotationY={Math.PI}
        role="cover"
        shirtColor="#4d8b7d"
        status={stage.status}
        flowSpeed={stage.flowSpeed}
        paused={paused}
        reducedMotion={reducedMotion}
        isNight={isNight}
        celebrateKey={selected ? 'sel' : null}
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
    ctx.fillStyle = isDark ? '#141a22' : '#1e2633';
    ctx.beginPath();
    ctx.roundRect(4, 4, 248, 104, 10);
    ctx.fill();
    ctx.strokeStyle = '#94a3b8';
    ctx.lineWidth = 3;
    ctx.stroke();

    ctx.fillStyle = '#34d399';
    ctx.font = '700 34px "PingFang SC", system-ui, sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(rate > 0 ? `${rate.toFixed(1)} /时` : '待命中', 128, 42);

    ctx.fillStyle = '#dce3ee';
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
  selected = false,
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

  useEffect(() => {
    return () => {
      boardTex.dispose();
    };
  }, [boardTex]);

  const leftCol = accounts[0]?.accentColor ?? '#d96b4e';
  const rightCol = accounts[1]?.accentColor ?? '#4a7fa8';
  const celebrateSignal = latestAckId ?? (selected ? 'sel' : null);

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
            flowSpeed={stage.flowSpeed}
            paused={paused}
            reducedMotion={reducedMotion}
            isNight={isNight}
            scale={0.96}
          />
        );
      })}

      <PublishBubbleStream
        active={isLit}
        flowSpeed={stage.flowSpeed}
        paused={paused}
        reducedMotion={reducedMotion}
        theme={theme}
        pulses={recentPulses}
        latestAckId={latestAckId}
      />

      {/* 拉丝钛银边框迷你翻牌吞吐屏 */}
      <group position={[0, 1.18, 0.44]}>
        <mesh castShadow>
          <boxGeometry args={[1.3, 0.62, 0.08]} />
          <meshStandardMaterial color={theme.brassTrim} roughness={0.24} metalness={0.84} />
        </mesh>
        <mesh position={[0, 0, 0.046]}>
          <planeGeometry args={[1.22, 0.54]} />
          <meshBasicMaterial map={boardTex} />
        </mesh>
      </group>

      <MiniatureWorker
        position={[-0.72, 0, 0.88]}
        rotationY={Math.PI}
        role="publish"
        shirtColor={leftCol}
        hasHeadset
        status={stage.status}
        flowSpeed={stage.flowSpeed}
        paused={paused}
        reducedMotion={reducedMotion}
        isNight={isNight}
        celebrateKey={celebrateSignal}
        phaseOffset={0.2}
      />
      <MiniatureWorker
        position={[0.72, 0, 0.88]}
        rotationY={Math.PI}
        role="publish"
        shirtColor={rightCol}
        hasHeadset
        status={stage.status}
        flowSpeed={stage.flowSpeed}
        paused={paused}
        reducedMotion={reducedMotion}
        isNight={isNight}
        celebrateKey={celebrateSignal}
        phaseOffset={1.9}
      />
    </group>
  );
}
