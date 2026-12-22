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
      m.position.y = 0.24 + h * 0.24;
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
      {/* 迷你玻璃隔音录音棚 */}
      <group position={[0, 0, -0.15]}>
        <mesh position={[0, 0.72, -0.68]} castShadow>
          <boxGeometry args={[1.65, 1.44, 0.12]} />
          <meshStandardMaterial color="#3c4c5e" roughness={0.7} />
        </mesh>
        <mesh position={[-0.78, 0.72, 0]} castShadow>
          <boxGeometry args={[0.1, 1.44, 1.38]} />
          <meshStandardMaterial
            color="#a9d1e8"
            transparent
            opacity={0.34}
            roughness={0.1}
            metalness={0.15}
          />
        </mesh>
        <mesh position={[0.78, 0.72, 0]} castShadow>
          <boxGeometry args={[0.1, 1.44, 1.38]} />
          <meshStandardMaterial
            color="#a9d1e8"
            transparent
            opacity={0.34}
            roughness={0.1}
            metalness={0.15}
          />
        </mesh>
        <mesh position={[0, 1.45, 0]} castShadow>
          <boxGeometry args={[1.72, 0.09, 1.48]} />
          <meshStandardMaterial color={theme.woodFrame} roughness={0.5} />
        </mesh>

        {/* 门楣 ON-AIR 录音状态指示灯 */}
        <mesh position={[0, 1.46, 0.75]}>
          <boxGeometry args={[0.46, 0.11, 0.06]} />
          <meshStandardMaterial
            ref={onAirRef}
            color={isLit ? '#fb7185' : '#475569'}
            emissive={isLit ? '#f43f5e' : '#000000'}
            emissiveIntensity={isLit ? 1.2 : 0.1}
            roughness={0.25}
          />
        </mesh>

        {/* 播音室大振膜电容麦 (.glb) */}
        <GlbStudioMic position={[0, 0, 0.12]} scale={0.95} />

        {/* 5 根多频段跳动声波频谱柱 */}
        {[-0.48, -0.24, 0, 0.24, 0.48].map((bx, i) => (
          <mesh
            key={i}
            ref={(el) => {
              barRefs.current[i] = el;
            }}
            position={[bx, 0.45, -0.56]}
          >
            <boxGeometry args={[0.13, 0.48, 0.055]} />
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
        <meshStandardMaterial color={theme.deskWood} roughness={0.56} />
      </mesh>
      {[
        [-0.78, -0.36],
        [0.78, -0.36],
        [-0.78, 0.28],
        [0.78, 0.28],
      ].map(([lx, lz], idx) => (
        <mesh key={idx} position={[lx, 0.2, lz]} castShadow>
          <boxGeometry args={[0.08, 0.4, 0.08]} />
          <meshStandardMaterial color={theme.woodBaseDark} roughness={0.65} />
        </mesh>
      ))}
      <mesh position={[0, 0.86, -0.34]} castShadow>
        <boxGeometry args={[1.56, 0.66, 0.08]} />
        <meshStandardMaterial color={theme.screenBg} roughness={0.26} />
      </mesh>
      {/* 双轨分段词界字幕块 */}
      {[-0.44, -0.08, 0.34].map((sx, idx) => (
        <mesh key={`sub-a-${idx}`} position={[sx, 0.96, -0.29]}>
          <boxGeometry args={[idx === 1 ? 0.36 : 0.28, 0.085, 0.02]} />
          <meshStandardMaterial
            color={isLit ? '#34d399' : '#4a6073'}
            emissive={isLit ? '#10b981' : '#000000'}
            emissiveIntensity={isLit ? 0.95 : 0}
          />
        </mesh>
      ))}
      {[-0.38, 0.05, 0.42].map((sx, idx) => (
        <mesh key={`sub-b-${idx}`} position={[sx, 0.76, -0.29]}>
          <boxGeometry args={[idx === 0 ? 0.38 : 0.26, 0.08, 0.02]} />
          <meshStandardMaterial
            color={isLit ? '#60a5fa' : '#405060'}
            emissive={isLit ? '#3b82f6' : '#000000'}
            emissiveIntensity={isLit ? 0.85 : 0}
          />
        </mesh>
      ))}
      {/* 移动节拍游标 */}
      <mesh ref={playheadRef} position={[0, 0.86, -0.272]}>
        <boxGeometry args={[0.042, 0.52, 0.032]} />
        <meshStandardMaterial
          color="#fbbf24"
          emissive="#f59e0b"
          emissiveIntensity={isLit ? 1.65 : 0.25}
        />
      </mesh>
      {/* 桌面校对旋钮盘 */}
      <mesh position={[0.42, 0.5, 0.14]} castShadow>
        <cylinderGeometry args={[0.095, 0.11, 0.04, 16]} />
        <meshStandardMaterial color={theme.brassTrim} roughness={0.28} metalness={0.85} />
      </mesh>

      <MiniatureWorker
        position={[0.1, 0, 0.78]}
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
  const fanRefs = useRef<Array<THREE.Group | null>>([]);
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

  useFrame((_, rawDelta) => {
    const dt = Math.min(rawDelta, 0.05);
    fanRefs.current.forEach((fan, idx) => {
      if (!fan) return;
      const r = racks[idx];
      if (!r || r.status === 'idle' || paused || reducedMotion) return;
      const spd = r.status === 'busy' ? 12.5 : 7.0;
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
                emissiveIntensity={isOn ? 1.7 : 0.15}
              />
            </mesh>
            {/* 负载条格 */}
            {[0.58, 0.78, 0.98].map((ly, li) => (
              <mesh key={li} position={[0, ly, 0.43]}>
                <boxGeometry args={[0.4, 0.075, 0.02]} />
                <meshStandardMaterial
                  color={isOn && rack.loadPct >= (li + 1) * 28 ? stCol.glow : '#28313e'}
                  emissive={isOn && rack.loadPct >= (li + 1) * 28 ? stCol.main : '#000000'}
                  emissiveIntensity={isOn ? 1.1 : 0}
                />
              </mesh>
            ))}
            {/* 顶置十字四叶金属散热风扇 */}
            <group
              ref={(el) => {
                fanRefs.current[idx] = el;
              }}
              position={[0, 1.43, 0]}
            >
              <mesh>
                <boxGeometry args={[0.38, 0.032, 0.082]} />
                <meshStandardMaterial color="#cbd5e1" roughness={0.26} metalness={0.8} />
              </mesh>
              <mesh rotation={[0, Math.PI / 2, 0]}>
                <boxGeometry args={[0.38, 0.032, 0.082]} />
                <meshStandardMaterial color="#cbd5e1" roughness={0.26} metalness={0.8} />
              </mesh>
            </group>
            <mesh position={[0, 1.41, 0]}>
              <cylinderGeometry args={[0.2, 0.2, 0.02, 16]} />
              <meshStandardMaterial color="#1f2730" roughness={0.58} />
            </mesh>
          </group>
        );
      })}

      {/* 渲染工程师在 3 台塔机之间迈步来回巡检 */}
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
        scannerRef.current.position.y = 0.5 + Math.sin(t * 2.8) * 0.32;
      } else {
        scannerRef.current.position.y = 0.52;
      }
    }
    // Realistic NAS disk IOPS activity blink pattern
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
      {/* 光学质检扫描拱门 */}
      <group position={[-0.58, 0, 0.05]}>
        <mesh position={[-0.4, 0.56, 0]} castShadow>
          <boxGeometry args={[0.14, 1.12, 0.56]} />
          <meshStandardMaterial color="#49596b" roughness={0.42} metalness={0.28} />
        </mesh>
        <mesh position={[0.4, 0.56, 0]} castShadow>
          <boxGeometry args={[0.14, 1.12, 0.56]} />
          <meshStandardMaterial color="#49596b" roughness={0.42} metalness={0.28} />
        </mesh>
        <mesh position={[0, 1.1, 0]} castShadow>
          <boxGeometry args={[0.96, 0.16, 0.6]} />
          <meshStandardMaterial color={theme.woodFrame} roughness={0.48} />
        </mesh>
        {/* 半透明激光扫描幕帘 */}
        <mesh position={[0, 0.54, 0]}>
          <planeGeometry args={[0.66, 0.88]} />
          <meshBasicMaterial
            color="#34d399"
            transparent
            opacity={isLit ? 0.12 : 0.03}
            side={THREE.DoubleSide}
            depthWrite={false}
          />
        </mesh>
        {/* 扫光激光片 */}
        <mesh ref={scannerRef} position={[0, 0.52, 0]}>
          <boxGeometry args={[0.66, 0.032, 0.44]} />
          <meshStandardMaterial
            color="#34d399"
            emissive="#10b981"
            emissiveIntensity={isLit ? 1.75 : 0.25}
            transparent
            opacity={isLit ? 0.86 : 0.25}
          />
        </mesh>
      </group>

      {/* 4 盘位微缩 NAS 档案阵列（支持真实磁盘读写高频闪灯） */}
      <group position={[0.62, 0, -0.05]}>
        <mesh position={[0, 0.68, 0]} castShadow receiveShadow>
          <boxGeometry args={[0.92, 1.36, 0.82]} />
          <meshStandardMaterial color="#324050" roughness={0.42} metalness={0.35} />
        </mesh>
        {[0.28, 0.54, 0.8, 1.06].map((by, i) => (
          <group key={i} position={[0, by, 0.42]}>
            <mesh>
              <boxGeometry args={[0.7, 0.16, 0.03]} />
              <meshStandardMaterial color="#4b5e73" roughness={0.48} metalness={0.25} />
            </mesh>
            <mesh position={[0.24, 0, 0.02]}>
              <sphereGeometry args={[0.034, 10, 10]} />
              <meshStandardMaterial
                ref={(el) => {
                  ledRefs.current[i] = el;
                }}
                color={i === 0 ? '#10b981' : '#38bdf8'}
                emissive={i === 0 ? '#10b981' : '#60a5fa'}
                emissiveIntensity={isNight ? 1.6 : 0.85}
              />
            </mesh>
          </group>
        ))}
      </group>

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
      {/* 双通道并列精雕发报控制台 (.glb) — 旋转胶片盘、扫空抛物面天线与翡翠电波环 */}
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

      {/* 实时飘出刚完成集数的 3D 弹性气泡流 */}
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
          <meshStandardMaterial color={theme.brassTrim} roughness={0.32} metalness={0.82} />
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
