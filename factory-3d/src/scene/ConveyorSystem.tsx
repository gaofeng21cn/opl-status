import { useEffect, useMemo, useRef } from 'react';
import { Billboard } from '@react-three/drei';
import { useFrame } from '@react-three/fiber';
import * as THREE from 'three';
import { soundFx } from '../audio/soundFx.ts';
import type { FactoryStageView } from '../data/types.ts';
import {
  BELT_WIDTH,
  BELT_Y,
  CONVEYOR_CURVE,
  CONVEYOR_TOTAL_LENGTH,
  PLINTH_HEIGHT,
  STATION_LAYOUTS,
  sampleConveyorPoint,
} from './layout.ts';
import type { SceneThemePalette } from './themePalette.ts';

const BELT_VERTEX = /* glsl */ `
  varying vec2 vUv;
  void main() {
    vUv = uv;
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  }
`;

const BELT_FRAGMENT = /* glsl */ `
  uniform vec3 uBaseColor;
  uniform vec3 uChevronColor;
  uniform float uOffset;
  uniform float uTotalLen;
  varying vec2 vUv;

  void main() {
    float xDist = abs(vUv.x - 0.5) * 2.0;
    float yPos = vUv.y * uTotalLen * 1.45 - uOffset;
    float chevron = fract(yPos - xDist * 0.36);
    float band = smoothstep(0.40, 0.47, chevron) * (1.0 - smoothstep(0.62, 0.69, chevron));
    float edgeMask = 1.0 - smoothstep(0.82, 0.95, xDist);
    vec3 col = mix(uBaseColor, uChevronColor, band * edgeMask * 0.72);
    gl_FragColor = vec4(col, 1.0);
  }
`;

export interface FollowedTokenPose {
  active: boolean;
  x: number;
  y: number;
  z: number;
  angle: number;
  stageIndex: number;
}

interface ConveyorSystemProps {
  stages: FactoryStageView[];
  theme: SceneThemePalette;
  paused: boolean;
  reducedMotion: boolean;
  globalFlowSpeed: number;
  followedTokenId: number | null;
  followedPoseRef: React.MutableRefObject<FollowedTokenPose>;
  fallbackTitle: string | null;
  onSelectFollowToken: (tokenId: number) => void;
}

interface TokenSpec {
  id: number;
  baseT: number;
}

export const TOKEN_COUNT = 16;

const SPARKLE_COLORS = ['#fbbf24', '#34d399', '#f472b6', '#60a5fa', '#fb923c', '#a78bfa'];
const SPARKLE_DIRS: Array<[number, number, number]> = [
  [0.85, 1.15, 0.3],
  [-0.85, 1.2, 0.25],
  [0.35, 1.35, -0.8],
  [-0.4, 1.25, -0.78],
  [0.68, 1.05, -0.52],
  [-0.65, 1.1, 0.62],
];

/**
 * Build a continuous, gap-free 3D ribbon / rail along CONVEYOR_CURVE
 */
function buildSplineBoxRibbon(
  width: number,
  height: number,
  lateralOffset: number,
  yOffset: number,
  segments = 112,
): THREE.BufferGeometry {
  const positions: number[] = [];
  const normals: number[] = [];
  const uvs: number[] = [];
  const indices: number[] = [];

  const hw = width * 0.5;
  const hh = height * 0.5;
  // Cross-section corners: Top-Left(0), Top-Right(1), Right-Top(2), Right-Bot(3), Bot-Right(4), Bot-Left(5), Left-Bot(6), Left-Top(7)
  const localProfile: Array<{ x: number; y: number; nx: number; ny: number; u: number }> = [
    { x: -hw, y: hh, nx: 0, ny: 1, u: 0 },
    { x: hw, y: hh, nx: 0, ny: 1, u: 1 },
    { x: hw, y: hh, nx: 1, ny: 0, u: 1 },
    { x: hw, y: -hh, nx: 1, ny: 0, u: 0 },
    { x: hw, y: -hh, nx: 0, ny: -1, u: 1 },
    { x: -hw, y: -hh, nx: 0, ny: -1, u: 0 },
    { x: -hw, y: -hh, nx: -1, ny: 0, u: 0 },
    { x: -hw, y: hh, nx: -1, ny: 0, u: 1 },
  ];

  const pt = new THREE.Vector3();
  const tan = new THREE.Vector3();
  const right = new THREE.Vector3();

  for (let i = 0; i <= segments; i += 1) {
    const v = i / segments;
    CONVEYOR_CURVE.getPointAt(v, pt);
    CONVEYOR_CURVE.getTangentAt(v, tan);
    right.set(-tan.z, 0, tan.x).normalize();

    const cx = pt.x + right.x * lateralOffset;
    const cy = pt.y + yOffset;
    const cz = pt.z + right.z * lateralOffset;

    for (const p of localProfile) {
      positions.push(cx + right.x * p.x, cy + p.y, cz + right.z * p.x);
      normals.push(right.x * p.nx, p.ny, right.z * p.nx);
      uvs.push(p.u, v);
    }
  }

  const stride = localProfile.length;
  const sidePairs: Array<[number, number]> = [
    [0, 1], // top face
    [2, 3], // right face
    [4, 5], // bottom face
    [6, 7], // left face
  ];

  for (let i = 0; i < segments; i += 1) {
    const rowA = i * stride;
    const rowB = (i + 1) * stride;
    for (const [c0, c1] of sidePairs) {
      const a0 = rowA + c0;
      const a1 = rowA + c1;
      const b0 = rowB + c0;
      const b1 = rowB + c1;
      indices.push(a0, a1, b1, a0, b1, b0);
    }
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute('normal', new THREE.Float32BufferAttribute(normals, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geo.setIndex(indices);
  return geo;
}

function buildBeltTopRibbon(width: number, yOffset: number, segments = 112): THREE.BufferGeometry {
  const positions: number[] = [];
  const normals: number[] = [];
  const uvs: number[] = [];
  const indices: number[] = [];

  const hw = width * 0.5;
  const pt = new THREE.Vector3();
  const tan = new THREE.Vector3();
  const right = new THREE.Vector3();

  for (let i = 0; i <= segments; i += 1) {
    const v = i / segments;
    CONVEYOR_CURVE.getPointAt(v, pt);
    CONVEYOR_CURVE.getTangentAt(v, tan);
    right.set(-tan.z, 0, tan.x).normalize();

    positions.push(pt.x - right.x * hw, pt.y + yOffset, pt.z - right.z * hw);
    normals.push(0, 1, 0);
    uvs.push(0, v);

    positions.push(pt.x + right.x * hw, pt.y + yOffset, pt.z + right.z * hw);
    normals.push(0, 1, 0);
    uvs.push(1, v);
  }

  for (let i = 0; i < segments; i += 1) {
    const a = i * 2;
    const b = a + 1;
    const c = a + 2;
    const d = a + 3;
    indices.push(a, b, d, a, d, c);
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute('normal', new THREE.Float32BufferAttribute(normals, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geo.setIndex(indices);
  return geo;
}

function createFollowTagTexture(
  step: number,
  stageName: string,
  episodeTitle: string,
  isNight: boolean,
): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = 480;
  canvas.height = 112;
  const ctx = canvas.getContext('2d');
  if (ctx) {
    ctx.clearRect(0, 0, 480, 112);
    ctx.fillStyle = isNight ? 'rgba(18, 24, 34, 0.96)' : 'rgba(255, 253, 248, 0.98)';
    ctx.strokeStyle = '#f59e0b';
    ctx.lineWidth = 4;
    ctx.beginPath();
    ctx.roundRect(10, 10, 460, 92, 22);
    ctx.fill();
    ctx.stroke();

    ctx.fillStyle = '#f59e0b';
    ctx.font = '700 21px "PingFang SC", "Hiragino Sans GB", system-ui, sans-serif';
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    ctx.fillText(`跟拍导播 · 步骤 ${step} ${stageName}`, 28, 39);

    ctx.fillStyle = isNight ? '#f8fafc' : '#1e293b';
    ctx.font = '600 24px "PingFang SC", "Hiragino Sans GB", system-ui, sans-serif';
    const clipped = episodeTitle.length > 16 ? `${episodeTitle.slice(0, 16)}…` : episodeTitle;
    ctx.fillText(clipped, 28, 74);
  }
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 4;
  return tex;
}

function StationHandoffChutes({
  stages,
  theme,
  paused,
  reducedMotion,
}: {
  stages: FactoryStageView[];
  theme: SceneThemePalette;
  paused: boolean;
  reducedMotion: boolean;
}) {
  const paddleRefs = useRef<Array<THREE.Mesh | null>>([]);

  useFrame(({ clock }) => {
    if (paused || reducedMotion) return;
    const t = clock.getElapsedTime();
    paddleRefs.current.forEach((m, idx) => {
      if (!m) return;
      const st = stages[idx];
      const active = st && (st.status === 'active' || st.status === 'busy');
      m.rotation.y = active ? Math.sin(t * (2.4 + (st?.flowSpeed ?? 0.6)) + idx) * 0.28 : 0;
    });
  });

  return (
    <group name="station-handoff-chutes">
      {STATION_LAYOUTS.map((lay, idx) => {
        const stationEdgeZ = lay.position[2] + lay.facingZ * (lay.size[1] * 0.5);
        const beltEdgeZ = lay.beltAnchorZ - lay.facingZ * (BELT_WIDTH * 0.5 + 0.04);
        const chuteLen = Math.abs(beltEdgeZ - stationEdgeZ);
        if (chuteLen <= 0.08) return null;
        const midZ = (stationEdgeZ + beltEdgeZ) * 0.5;
        const cx = lay.position[0] + lay.chuteXOffset;
        const st = stages[idx];
        const isLit = st && (st.status === 'active' || st.status === 'busy');

        return (
          <group key={lay.id} position={[cx, PLINTH_HEIGHT + 0.03, midZ]}>
            {/* 木质接驳滑槽底板 */}
            <mesh receiveShadow castShadow>
              <boxGeometry args={[0.38, 0.035, chuteLen + 0.04]} />
              <meshStandardMaterial color={theme.woodFrame} roughness={0.58} />
            </mesh>
            {/* 两侧黄铜微缩滑轨 */}
            <mesh position={[-0.18, 0.026, 0]} castShadow>
              <boxGeometry args={[0.035, 0.045, chuteLen + 0.02]} />
              <meshStandardMaterial color={theme.brassTrim} roughness={0.32} metalness={0.82} />
            </mesh>
            <mesh position={[0.18, 0.026, 0]} castShadow>
              <boxGeometry args={[0.035, 0.045, chuteLen + 0.02]} />
              <meshStandardMaterial color={theme.brassTrim} roughness={0.32} metalness={0.82} />
            </mesh>
            {/* 滚轴细节与末端摆动拨杆 */}
            {[-0.22, 0, 0.22].map((rz, ri) => (
              <mesh key={ri} position={[0, 0.022, rz * chuteLen]} rotation={[0, 0, Math.PI / 2]}>
                <cylinderGeometry args={[0.014, 0.014, 0.32, 10]} />
                <meshStandardMaterial color={theme.brassTrim} roughness={0.35} metalness={0.78} />
              </mesh>
            ))}
            <mesh
              ref={(el) => {
                paddleRefs.current[idx] = el;
              }}
              position={[0.14, 0.055, lay.facingZ * (chuteLen * 0.42)]}
            >
              <boxGeometry args={[0.22, 0.025, 0.045]} />
              <meshStandardMaterial
                color={isLit ? '#10b981' : theme.brassTrim}
                emissive={isLit ? '#10b981' : '#000000'}
                emissiveIntensity={isLit ? 0.55 : 0}
                roughness={0.32}
                metalness={0.65}
              />
            </mesh>
          </group>
        );
      })}
    </group>
  );
}

function WorkToken({
  index,
  stages,
  paused,
  reducedMotion,
  baseT,
  isNight,
  isFollowed,
  followedPoseRef,
  fallbackTitle,
  onSelectFollowToken,
}: {
  index: number;
  stages: FactoryStageView[];
  paused: boolean;
  reducedMotion: boolean;
  baseT: number;
  isNight: boolean;
  isFollowed: boolean;
  followedPoseRef: React.MutableRefObject<FollowedTokenPose>;
  fallbackTitle: string | null;
  onSelectFollowToken: (id: number) => void;
}) {
  const groupRef = useRef<THREE.Group>(null);
  const mediaWrapRef = useRef<THREE.Group>(null);
  const sparkleRefs = useRef<Array<THREE.Mesh | null>>([]);
  const followRingRef = useRef<THREE.Mesh>(null);
  const progressRef = useRef(baseT);
  const prevStageRef = useRef<number>(sampleConveyorPoint(baseT).stageIndex);
  const morphTimerRef = useRef(0);

  const paperRef = useRef<THREE.Mesh>(null);
  const cutoutRef = useRef<THREE.Group>(null);
  const audioRef = useRef<THREE.Group>(null);
  const filmRef = useRef<THREE.Group>(null);
  const sealedRef = useRef<THREE.Group>(null);

  const curStageForLabel = stages[prevStageRef.current] ?? stages[0];
  const epTitle =
    curStageForLabel?.activeTitle ??
    fallbackTitle ??
    '标准剪纸成片正在流水线加工';

  const followTex = useMemo(() => {
    if (!isFollowed || !curStageForLabel) return null;
    return createFollowTagTexture(
      curStageForLabel.step,
      curStageForLabel.shortLabel,
      epTitle,
      isNight,
    );
  }, [isFollowed, curStageForLabel?.step, curStageForLabel?.shortLabel, epTitle, isNight]);

  useEffect(() => {
    return () => {
      followTex?.dispose();
    };
  }, [followTex]);

  useFrame(({ clock }, rawDelta) => {
    const dt = Math.min(rawDelta, 0.05);
    const curSample = sampleConveyorPoint(progressRef.current);
    const st = stages[curSample.stageIndex];
    const isIdle = !st || st.status === 'idle';
    const localSpeed = st ? st.flowSpeed : 0;

    // 经过工位加工点与合规闸门时自然微顿挫减速，强化“被加工盖章”的物理节奏
    const dwellMul = 1 - curSample.dwellFactor * 0.42;

    if (!paused && !reducedMotion && !isIdle) {
      progressRef.current =
        (progressRef.current + dt * 0.025 * (0.2 + localSpeed) * dwellMul) % 1;
    }

    const s = sampleConveyorPoint(progressRef.current);
    const stageIdx = s.stageIndex;

    // 检测跨阶段介质变形，触发弹性 Pop + 3D 彩屑粒子飞溅
    if (stageIdx !== prevStageRef.current) {
      prevStageRef.current = stageIdx;
      if (!paused && !reducedMotion) {
        morphTimerRef.current = 0.62;
        if (isFollowed) soundFx.playMorphPop();
      }
    }

    if (morphTimerRef.current > 0 && !paused && !reducedMotion) {
      morphTimerRef.current = Math.max(0, morphTimerRef.current - dt);
    }

    const g = groupRef.current;
    const activeSt = stages[stageIdx];
    const show =
      isFollowed ||
      (!isIdle && activeSt
        ? index < Math.max(4, Math.round(activeSt.busyness * TOKEN_COUNT) + 4)
        : false);

    if (g) {
      const morphP = morphTimerRef.current > 0 ? 1 - morphTimerRef.current / 0.62 : 1;
      const hopY =
        morphTimerRef.current > 0
          ? Math.sin(morphP * Math.PI) * 0.16
          : Math.sin(clock.getElapsedTime() * 3.2 + index) * 0.008;
      g.position.set(s.x, BELT_Y + 0.145 + hopY, s.z);
      g.rotation.set(0, s.angle, s.bankAngle);
      g.visible = show;
    }

    if (mediaWrapRef.current) {
      if (morphTimerRef.current > 0) {
        const p = 1 - morphTimerRef.current / 0.62;
        // Overshoot spring pop curve: 0.65 -> 1.28 -> 0.96 -> 1.0
        const elastic =
          1 + Math.exp(-p * 5.2) * Math.sin(p * Math.PI * 2.6) * 0.42;
        mediaWrapRef.current.scale.setScalar(elastic);
      } else {
        mediaWrapRef.current.scale.setScalar(isFollowed ? 1.14 : 1.0);
      }
    }

    // 3D Sparkle Confetti Burst on transformation
    sparkleRefs.current.forEach((sp, si) => {
      if (!sp) return;
      if (morphTimerRef.current <= 0) {
        sp.visible = false;
        return;
      }
      const p = 1 - morphTimerRef.current / 0.62;
      const dir = SPARKLE_DIRS[si % SPARKLE_DIRS.length]!;
      sp.visible = true;
      sp.position.set(
        dir[0] * p * 0.44,
        0.06 + (dir[1] * p - 1.3 * p * p) * 0.42,
        dir[2] * p * 0.44,
      );
      sp.rotation.set(p * 6 + si, p * 5, p * 4);
      sp.scale.setScalar(Math.max(0.01, (1 - p) * 0.95));
    });

    if (followRingRef.current && isFollowed) {
      followRingRef.current.rotation.z = clock.getElapsedTime() * 1.8;
    }

    if (isFollowed) {
      followedPoseRef.current = {
        active: true,
        x: s.x,
        y: BELT_Y + 0.16,
        z: s.z,
        angle: s.angle,
        stageIndex: stageIdx,
      };
    }

    if (paperRef.current) paperRef.current.visible = stageIdx <= 1;
    if (cutoutRef.current) cutoutRef.current.visible = stageIdx === 2;
    if (audioRef.current) audioRef.current.visible = stageIdx === 3 || stageIdx === 4;
    if (filmRef.current) filmRef.current.visible = stageIdx === 5;
    if (sealedRef.current) sealedRef.current.visible = stageIdx >= 6;
  });

  return (
    <group
      ref={groupRef}
      onClick={(e) => {
        e.stopPropagation();
        soundFx.playStationSelect((prevStageRef.current % 8) + 1);
        onSelectFollowToken(index);
      }}
      onPointerOver={(e) => {
        e.stopPropagation();
        soundFx.playHoverTick();
        document.body.style.cursor = 'pointer';
      }}
      onPointerOut={(e) => {
        e.stopPropagation();
        document.body.style.cursor = 'auto';
      }}
    >
      <group ref={mediaWrapRef}>
        {/* ①-② 文稿 / 分镜卡片（带微缩火漆印点） */}
        <group ref={paperRef}>
          <mesh castShadow>
            <boxGeometry args={[0.33, 0.06, 0.41]} />
            <meshStandardMaterial color="#fff9ee" roughness={0.78} />
          </mesh>
          <mesh position={[0.08, 0.036, 0.11]}>
            <cylinderGeometry args={[0.042, 0.042, 0.016, 12]} />
            <meshStandardMaterial color="#d97757" roughness={0.45} />
          </mesh>
        </group>

        {/* ③ 彩色立体剪纸叠片 */}
        <group ref={cutoutRef} visible={false}>
          <mesh position={[0, -0.02, 0]} castShadow>
            <boxGeometry args={[0.35, 0.04, 0.37]} />
            <meshStandardMaterial color="#e8b87d" roughness={0.8} />
          </mesh>
          <mesh position={[0, 0.055, 0]} rotation={[0.18, 0.25, 0]} castShadow>
            <boxGeometry args={[0.27, 0.13, 0.05]} />
            <meshStandardMaterial color="#e07a5f" roughness={0.74} />
          </mesh>
          <mesh position={[0.04, 0.085, 0.08]} rotation={[-0.1, -0.2, 0]} castShadow>
            <boxGeometry args={[0.21, 0.095, 0.04]} />
            <meshStandardMaterial color="#3d9a8b" roughness={0.74} />
          </mesh>
        </group>

        {/* ④-⑤ 带暖金声波环的媒体盒 */}
        <group ref={audioRef} visible={false}>
          <mesh castShadow>
            <boxGeometry args={[0.34, 0.16, 0.34]} />
            <meshStandardMaterial color="#3f6e94" roughness={0.48} metalness={0.18} />
          </mesh>
          <mesh position={[0, 0.11, 0]} rotation={[-Math.PI / 2, 0, 0]}>
            <ringGeometry args={[0.08, 0.13, 18]} />
            <meshStandardMaterial
              color="#f6c453"
              emissive="#f6c453"
              emissiveIntensity={0.95}
              side={THREE.DoubleSide}
            />
          </mesh>
        </group>

        {/* ⑥ 深色微缩金属胶片盒 */}
        <group ref={filmRef} visible={false}>
          <mesh castShadow>
            <cylinderGeometry args={[0.195, 0.195, 0.145, 20]} />
            <meshStandardMaterial color="#2f3a4a" roughness={0.34} metalness={0.55} />
          </mesh>
          <mesh position={[0, 0.08, 0]}>
            <cylinderGeometry args={[0.068, 0.068, 0.032, 14]} />
            <meshStandardMaterial color="#d4ab5c" roughness={0.26} metalness={0.85} />
          </mesh>
        </group>

        {/* ⑦-⑧ 贴翡翠绿封条的成片档案盒 */}
        <group ref={sealedRef} visible={false}>
          <mesh castShadow>
            <boxGeometry args={[0.36, 0.2, 0.32]} />
            <meshStandardMaterial color="#2c4960" roughness={0.42} metalness={0.18} />
          </mesh>
          <mesh position={[0, 0.105, 0]}>
            <boxGeometry args={[0.385, 0.028, 0.095]} />
            <meshStandardMaterial
              color="#10b981"
              emissive="#10b981"
              emissiveIntensity={0.85}
              roughness={0.25}
            />
          </mesh>
        </group>
      </group>

      {/* 变形瞬间的微缩彩屑星尘粒子 */}
      {SPARKLE_COLORS.map((col, si) => (
        <mesh
          key={si}
          ref={(el) => {
            sparkleRefs.current[si] = el;
          }}
          visible={false}
        >
          <octahedronGeometry args={[0.048, 0]} />
          <meshStandardMaterial
            color={col}
            emissive={col}
            emissiveIntensity={1.25}
            roughness={0.2}
          />
        </mesh>
      ))}

      {/* 跟拍锁定光环与实时剧集名铭牌 */}
      {isFollowed && (
        <>
          <mesh
            ref={followRingRef}
            position={[0, -0.09, 0]}
            rotation={[-Math.PI / 2, 0, 0]}
          >
            <ringGeometry args={[0.28, 0.35, 24]} />
            <meshBasicMaterial
              color="#f59e0b"
              transparent
              opacity={0.9}
              side={THREE.DoubleSide}
            />
          </mesh>
          {followTex && (
            <Billboard position={[0, 0.72, 0]}>
              <mesh>
                <planeGeometry args={[2.05, 0.48]} />
                <meshBasicMaterial map={followTex} transparent depthWrite={false} />
              </mesh>
            </Billboard>
          )}
        </>
      )}
    </group>
  );
}

export function ConveyorSystem({
  stages,
  theme,
  paused,
  reducedMotion,
  globalFlowSpeed,
  followedTokenId,
  followedPoseRef,
  fallbackTitle,
  onSelectFollowToken,
}: ConveyorSystemProps) {
  const offsetRef = useRef(0);
  const isNight = theme.mode === 'night';

  const geometries = useMemo(() => {
    const railOffset = BELT_WIDTH * 0.5 + 0.032;
    return {
      plinth: buildSplineBoxRibbon(BELT_WIDTH + 0.14, 0.16, 0, -0.1, 112),
      beltTop: buildBeltTopRibbon(BELT_WIDTH - 0.06, 0.008, 112),
      leftRail: buildSplineBoxRibbon(0.065, 0.095, -railOffset, 0.032, 112),
      rightRail: buildSplineBoxRibbon(0.065, 0.095, railOffset, 0.032, 112),
    };
  }, []);

  useEffect(() => {
    return () => {
      geometries.plinth.dispose();
      geometries.beltTop.dispose();
      geometries.leftRail.dispose();
      geometries.rightRail.dispose();
    };
  }, [geometries]);

  const beltMaterial = useMemo(
    () =>
      new THREE.ShaderMaterial({
        uniforms: {
          uBaseColor: { value: new THREE.Color(theme.beltBase) },
          uChevronColor: { value: new THREE.Color(theme.beltChevron) },
          uOffset: { value: 0 },
          uTotalLen: { value: CONVEYOR_TOTAL_LENGTH },
        },
        vertexShader: BELT_VERTEX,
        fragmentShader: BELT_FRAGMENT,
      }),
    [],
  );

  const baseColorTarget = useRef(new THREE.Color(theme.beltBase));
  const chevronColorTarget = useRef(new THREE.Color(theme.beltChevron));

  useFrame((_, rawDelta) => {
    const dt = Math.min(rawDelta, 0.05);
    const speed = paused || reducedMotion ? 0 : Math.min(1.75, Math.max(0, globalFlowSpeed));
    offsetRef.current += dt * speed * 1.25;

    baseColorTarget.current.set(theme.beltBase);
    chevronColorTarget.current.set(theme.beltChevron);
    beltMaterial.uniforms.uBaseColor!.value.lerp(baseColorTarget.current, 0.12);
    beltMaterial.uniforms.uChevronColor!.value.lerp(chevronColorTarget.current, 0.12);
    beltMaterial.uniforms.uOffset!.value = offsetRef.current;

    if (followedTokenId === null) {
      followedPoseRef.current.active = false;
    }
  });

  const tokens = useMemo<TokenSpec[]>(
    () =>
      Array.from({ length: TOKEN_COUNT }, (_, i) => ({
        id: i,
        baseT: i / TOKEN_COUNT,
      })),
    [],
  );

  return (
    <group name="conveyor-system">
      {/* 无缝一体化圆角履带底座、流光履带面与双侧黄铜导轨 */}
      <mesh geometry={geometries.plinth} receiveShadow castShadow>
        <meshStandardMaterial color={theme.beltRail} roughness={0.58} />
      </mesh>
      <mesh geometry={geometries.beltTop} receiveShadow>
        <primitive object={beltMaterial} attach="material" />
      </mesh>
      <mesh geometry={geometries.leftRail} castShadow>
        <meshStandardMaterial color={theme.brassTrim} roughness={0.3} metalness={0.82} />
      </mesh>
      <mesh geometry={geometries.rightRail} castShadow>
        <meshStandardMaterial color={theme.brassTrim} roughness={0.3} metalness={0.82} />
      </mesh>

      {/* 八大工位与主履带之间的黄铜送料接驳滑槽 */}
      <StationHandoffChutes
        stages={stages}
        theme={theme}
        paused={paused}
        reducedMotion={reducedMotion}
      />

      {/* 流转变形作品胶囊（支持点击跟拍与跨工位弹性粒子变形） */}
      {tokens.map((tk) => (
        <WorkToken
          key={tk.id}
          index={tk.id}
          stages={stages}
          paused={paused}
          reducedMotion={reducedMotion}
          baseT={tk.baseT}
          isNight={isNight}
          isFollowed={followedTokenId === tk.id}
          followedPoseRef={followedPoseRef}
          fallbackTitle={fallbackTitle}
          onSelectFollowToken={onSelectFollowToken}
        />
      ))}
    </group>
  );
}
