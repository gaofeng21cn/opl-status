import { useEffect, useMemo, useRef, useState } from 'react';
import { Billboard } from '@react-three/drei';
import { useFrame } from '@react-three/fiber';
import * as THREE from 'three';
import { soundFx } from '../audio/soundFx.ts';
import type { PublishPulseEvent } from '../data/types.ts';
import type { SceneThemePalette } from './themePalette.ts';

interface BubbleItem {
  key: number;
  lane: 0 | 1; // 0 = left (-1.18), 1 = right (+1.18)
  title: string;
  accountLabel: string;
  accentColor: string;
  progress: number; // 0..1
  duration: number; // seconds
}

const FALLBACK_PULSES: PublishPulseEvent[] = [
  {
    id: 'fb-1',
    accountId: 'channel-a',
    accountLabel: '频道 A',
    title: '示例剧集第 01 集：内容准备完成',
    actionLabel: '原位换视频',
    at: '',
    accentColor: '#d96b4e',
  },
  {
    id: 'fb-2',
    accountId: 'channel-b',
    accountLabel: '频道 B',
    title: '示例剧集第 02 集：双通道同步演示',
    actionLabel: '原位换视频',
    at: '',
    accentColor: '#0369a1',
  },
];

function shortenLabel(name: string): string {
  return name.length > 8 ? `${name.slice(0, 7)}…` : name;
}

/** Elastic backOut spring curve for game-like bubble pop-in */
function easeOutBack(x: number): number {
  const c1 = 1.95;
  const c3 = c1 + 1;
  return 1 + c3 * Math.pow(x - 1, 3) + c1 * Math.pow(x - 1, 2);
}

function createBubbleTexture(
  accountLabel: string,
  title: string,
  accentColor: string,
  isNight: boolean,
): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = 560;
  canvas.height = 132;
  const ctx = canvas.getContext('2d');
  if (ctx) {
    ctx.clearRect(0, 0, 560, 132);

    ctx.save();
    ctx.shadowColor = isNight ? 'rgba(0, 0, 0, 0.5)' : 'rgba(60, 42, 24, 0.22)';
    ctx.shadowBlur = 14;
    ctx.shadowOffsetY = 4;
    ctx.fillStyle = isNight ? 'rgba(20, 24, 33, 0.96)' : 'rgba(255, 255, 255, 0.99)';
    ctx.beginPath();
    ctx.roundRect(12, 10, 536, 104, 24);
    ctx.fill();
    ctx.restore();

    ctx.strokeStyle = isNight ? 'rgba(218, 174, 96, 0.84)' : accentColor;
    ctx.lineWidth = 4;
    ctx.beginPath();
    ctx.roundRect(12, 10, 536, 104, 24);
    ctx.stroke();

    ctx.fillStyle = '#10b981';
    ctx.beginPath();
    ctx.arc(46, 46, 15, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = '#ffffff';
    ctx.font = '700 20px system-ui, sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText('✓', 46, 47);

    ctx.fillStyle = accentColor;
    ctx.font = '700 23px "PingFang SC", "Hiragino Sans GB", sans-serif';
    ctx.textAlign = 'left';
    ctx.fillText(`已同步 · ${shortenLabel(accountLabel)}`, 74, 47);

    ctx.fillStyle = isNight ? '#f6f0e6' : '#2b231b';
    ctx.font = '600 26px "PingFang SC", "Hiragino Sans GB", sans-serif';
    const clipped = title.length > 17 ? `${title.slice(0, 17)}…` : title;
    ctx.fillText(clipped, 34, 86);
  }
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 4;
  return tex;
}

function FloatingBubble({
  item,
  isNight,
  isStatic,
}: {
  item: BubbleItem;
  isNight: boolean;
  isStatic: boolean;
}) {
  const tex = useMemo(
    () => createBubbleTexture(item.accountLabel, item.title, item.accentColor, isNight),
    [item.accountLabel, item.title, item.accentColor, isNight],
  );

  useEffect(() => {
    return () => {
      tex.dispose();
    };
  }, [tex]);

  const p = isStatic ? 0.42 : item.progress;
  const xBase = item.lane === 0 ? -1.18 : 1.18;
  const xDrift = Math.sin(p * Math.PI * 2.2 + item.lane) * 0.1;
  const y = 2.48 + Math.pow(p, 0.88) * 2.25;

  const opacity = isStatic
    ? 0.98
    : p < 0.1
      ? p / 0.1
      : p > 0.8
        ? Math.max(0, (1 - p) / 0.2)
        : 1;

  const popT = Math.min(1, p / 0.18);
  const scale = isStatic ? 1 : Math.max(0.25, easeOutBack(popT));

  return (
    <group position={[xBase + xDrift, y, 0.08]}>
      {/* 升空能量胶囊 + 尾迹星点 */}
      <mesh position={[0, -0.32, 0]} rotation={[0, p * 4.2, 0]} scale={scale}>
        <boxGeometry args={[0.24, 0.13, 0.18]} />
        <meshStandardMaterial
          color={item.accentColor}
          emissive={item.accentColor}
          emissiveIntensity={1.65}
          transparent
          opacity={opacity * 0.92}
        />
      </mesh>
      <mesh position={[0, -0.5, 0]} scale={scale * 0.65}>
        <octahedronGeometry args={[0.075, 0]} />
        <meshBasicMaterial
          color="#34d399"
          transparent
          opacity={opacity * 0.72}
          depthWrite={false}
        />
      </mesh>
      <Billboard follow lockX={false} lockY={false} lockZ={false}>
        <mesh scale={scale}>
          <planeGeometry args={[2.15, 0.51]} />
          <meshBasicMaterial
            map={tex}
            transparent
            opacity={opacity}
            depthWrite={false}
          />
        </mesh>
      </Billboard>
    </group>
  );
}

interface PublishBubbleStreamProps {
  active: boolean;
  flowSpeed: number;
  paused: boolean;
  reducedMotion: boolean;
  theme: SceneThemePalette;
  pulses: PublishPulseEvent[];
  latestAckId: string | null;
}

export function PublishBubbleStream({
  active,
  flowSpeed,
  paused,
  reducedMotion,
  theme,
  pulses,
  latestAckId,
}: PublishBubbleStreamProps) {
  const isNight = theme.mode === 'night';
  const pool = useMemo(() => {
    const merged = pulses.length > 0 ? [...pulses] : [...FALLBACK_PULSES];
    return merged;
  }, [pulses]);

  const poolRef = useRef(pool);
  poolRef.current = pool;

  const seqRef = useRef(10);
  const idxRef = useRef(0);
  const spawnTimerRef = useRef(0);
  const lastAckRef = useRef<string | null>(latestAckId);
  const itemsRef = useRef<BubbleItem[]>([
    {
      key: 1,
      lane: 0,
      title: pool[0]?.title ?? '完成同步',
      accountLabel: pool[0]?.accountLabel ?? '频道',
      accentColor: pool[0]?.accentColor ?? '#d96b4e',
      progress: 0.25,
      duration: 4.8,
    },
  ]);

  const [, setTick] = useState(0);
  const uiSyncAccRef = useRef(0);

  const spawnBubble = (ev: PublishPulseEvent, forceLane?: 0 | 1) => {
    const lane: 0 | 1 =
      forceLane !== undefined
        ? forceLane
        : seqRef.current % 2 === 0
          ? 0
          : 1;
    const nextItem: BubbleItem = {
      key: seqRef.current++,
      lane,
      title: ev.title,
      accountLabel: ev.accountLabel,
      accentColor: ev.accentColor,
      progress: 0,
      duration: flowSpeed >= 1.45 ? 3.8 : 4.8,
    };
    const next = [...itemsRef.current.filter((it) => it.lane !== lane), nextItem];
    itemsRef.current = next.slice(-2);
    soundFx.playPublishChime(lane);
    setTick((n) => n + 1);
  };

  useEffect(() => {
    if (!active || !latestAckId || latestAckId === lastAckRef.current) return;
    lastAckRef.current = latestAckId;
    const newest = poolRef.current[0];
    if (newest) spawnBubble(newest);
  }, [active, latestAckId]);

  useFrame((_, rawDelta) => {
    if (!active || paused || reducedMotion) return;
    const dt = Math.min(rawDelta, 0.05);

    const interval = Math.max(2.3, 5.0 - flowSpeed * 1.45);
    spawnTimerRef.current += dt;
    if (spawnTimerRef.current >= interval && poolRef.current.length > 0) {
      spawnTimerRef.current = 0;
      const ev = poolRef.current[idxRef.current % poolRef.current.length]!;
      idxRef.current += 1;
      const lane: 0 | 1 = idxRef.current % 2 === 1 ? 0 : 1;
      spawnBubble(ev, lane);
    }

    const updated: BubbleItem[] = [];
    for (const it of itemsRef.current) {
      const nextP = it.progress + dt / it.duration;
      if (nextP < 1) {
        updated.push({ ...it, progress: nextP });
      }
    }
    itemsRef.current = updated;

    uiSyncAccRef.current += dt;
    if (uiSyncAccRef.current >= 0.04) {
      uiSyncAccRef.current = 0;
      setTick((n) => n + 1);
    }
  });

  if (!active) return null;

  const isStatic = paused || reducedMotion;
  const visible = isStatic
    ? [
        {
          key: 0,
          lane: 0 as const,
          title: pool[0]?.title ?? '已同步',
          accountLabel: pool[0]?.accountLabel ?? '频道',
          accentColor: pool[0]?.accentColor ?? '#d96b4e',
          progress: 0.45,
          duration: 4.8,
        },
      ]
    : itemsRef.current;

  return (
    <group name="publish-bubble-stream">
      {visible.map((it) => (
        <FloatingBubble key={it.key} item={it} isNight={isNight} isStatic={isStatic} />
      ))}
    </group>
  );
}
