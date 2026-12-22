import { useMemo, useRef } from 'react';
import { useFrame } from '@react-three/fiber';
import * as THREE from 'three';
import type { FactoryStageView } from '../data/types.ts';
import {
  BELT_WIDTH,
  BELT_Y,
  CONVEYOR_SEGMENTS,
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
  uniform float uSegLen;
  varying vec2 vUv;

  void main() {
    float xDist = abs(vUv.x - 0.5) * 2.0;
    float yPos = vUv.y * uSegLen * 1.4 - uOffset;
    float chevron = fract(yPos - xDist * 0.35);
    float band = smoothstep(0.42, 0.48, chevron) * (1.0 - smoothstep(0.62, 0.68, chevron));
    float edgeMask = 1.0 - smoothstep(0.84, 0.94, xDist);
    vec3 col = mix(uBaseColor, uChevronColor, band * edgeMask * 0.65);
    gl_FragColor = vec4(col, 1.0);
  }
`;

interface ConveyorSystemProps {
  stages: FactoryStageView[];
  theme: SceneThemePalette;
  paused: boolean;
  reducedMotion: boolean;
  globalFlowSpeed: number;
}

interface TokenSpec {
  id: number;
  baseT: number;
}

const TOKEN_COUNT = 16;

function WorkToken({
  index,
  stages,
  paused,
  reducedMotion,
  baseT,
}: {
  index: number;
  stages: FactoryStageView[];
  paused: boolean;
  reducedMotion: boolean;
  baseT: number;
}) {
  const groupRef = useRef<THREE.Group>(null);
  const progressRef = useRef(baseT);

  const paperRef = useRef<THREE.Mesh>(null);
  const cutoutRef = useRef<THREE.Group>(null);
  const audioRef = useRef<THREE.Group>(null);
  const filmRef = useRef<THREE.Group>(null);
  const sealedRef = useRef<THREE.Group>(null);

  useFrame((_, rawDelta) => {
    const dt = Math.min(rawDelta, 0.05);
    const curSample = sampleConveyorPoint(progressRef.current);
    const st = stages[curSample.stageIndex];
    const isIdle = !st || st.status === 'idle';
    const localSpeed = st ? st.flowSpeed : 0;
    if (!paused && !reducedMotion && !isIdle) {
      progressRef.current = (progressRef.current + dt * 0.024 * (0.18 + localSpeed)) % 1;
    }

    const s = sampleConveyorPoint(progressRef.current);
    const g = groupRef.current;
    if (g) {
      g.position.set(s.x, BELT_Y + 0.14, s.z);
      g.rotation.y = s.angle;
      const show = !isIdle && st ? index < Math.max(3, Math.round(st.busyness * TOKEN_COUNT) + 3) : false;
      g.visible = show;
    }

    // 随所在环节变形为不同介质载体
    const stageIdx = s.stageIndex;
    if (paperRef.current) paperRef.current.visible = stageIdx <= 1;
    if (cutoutRef.current) cutoutRef.current.visible = stageIdx === 2;
    if (audioRef.current) audioRef.current.visible = stageIdx === 3 || stageIdx === 4;
    if (filmRef.current) filmRef.current.visible = stageIdx === 5;
    if (sealedRef.current) sealedRef.current.visible = stageIdx >= 6;
  });

  return (
    <group ref={groupRef}>
      {/* ①-② 文稿 / 分镜卡片 */}
      <mesh ref={paperRef} castShadow>
        <boxGeometry args={[0.32, 0.06, 0.4]} />
        <meshStandardMaterial color="#fff9ee" roughness={0.82} />
      </mesh>

      {/* ③ 彩色立体剪纸叠片 */}
      <group ref={cutoutRef} visible={false}>
        <mesh position={[0, -0.02, 0]} castShadow>
          <boxGeometry args={[0.34, 0.04, 0.36]} />
          <meshStandardMaterial color="#e8b87d" roughness={0.82} />
        </mesh>
        <mesh position={[0, 0.05, 0]} rotation={[0.18, 0.25, 0]} castShadow>
          <boxGeometry args={[0.26, 0.12, 0.05]} />
          <meshStandardMaterial color="#e07a5f" roughness={0.78} />
        </mesh>
        <mesh position={[0.04, 0.08, 0.08]} rotation={[-0.1, -0.2, 0]} castShadow>
          <boxGeometry args={[0.2, 0.09, 0.04]} />
          <meshStandardMaterial color="#3d9a8b" roughness={0.78} />
        </mesh>
      </group>

      {/* ④-⑤ 带暖金声波环的媒体盒 */}
      <group ref={audioRef} visible={false}>
        <mesh castShadow>
          <boxGeometry args={[0.34, 0.16, 0.34]} />
          <meshStandardMaterial color="#3f6e94" roughness={0.55} />
        </mesh>
        <mesh position={[0, 0.11, 0]} rotation={[-Math.PI / 2, 0, 0]}>
          <ringGeometry args={[0.08, 0.125, 16]} />
          <meshStandardMaterial
            color="#f6c453"
            emissive="#f6c453"
            emissiveIntensity={0.7}
            side={THREE.DoubleSide}
          />
        </mesh>
      </group>

      {/* ⑥ 深色微缩胶片盒 */}
      <group ref={filmRef} visible={false}>
        <mesh castShadow>
          <cylinderGeometry args={[0.19, 0.19, 0.14, 16]} />
          <meshStandardMaterial color="#2f3a4a" roughness={0.42} metalness={0.35} />
        </mesh>
        <mesh position={[0, 0.08, 0]}>
          <cylinderGeometry args={[0.06, 0.06, 0.03, 12]} />
          <meshStandardMaterial color="#caa256" roughness={0.35} metalness={0.7} />
        </mesh>
      </group>

      {/* ⑦-⑧ 贴翡翠绿封条的成片档案盒 */}
      <group ref={sealedRef} visible={false}>
        <mesh castShadow>
          <boxGeometry args={[0.36, 0.2, 0.32]} />
          <meshStandardMaterial color="#2c4960" roughness={0.46} />
        </mesh>
        <mesh position={[0, 0.105, 0]}>
          <boxGeometry args={[0.38, 0.025, 0.09]} />
          <meshStandardMaterial
            color="#10b981"
            emissive="#10b981"
            emissiveIntensity={0.55}
            roughness={0.3}
          />
        </mesh>
      </group>
    </group>
  );
}

export function ConveyorSystem({
  stages,
  theme,
  paused,
  reducedMotion,
  globalFlowSpeed,
}: ConveyorSystemProps) {
  const offsetRef = useRef(0);

  const beltMaterials = useMemo(() => {
    return CONVEYOR_SEGMENTS.map(
      (seg) =>
        new THREE.ShaderMaterial({
          uniforms: {
            uBaseColor: { value: new THREE.Color(theme.beltBase) },
            uChevronColor: { value: new THREE.Color(theme.beltChevron) },
            uOffset: { value: 0 },
            uSegLen: { value: seg.len },
          },
          vertexShader: BELT_VERTEX,
          fragmentShader: BELT_FRAGMENT,
        }),
    );
  }, []);

  useFrame((_, rawDelta) => {
    const dt = Math.min(rawDelta, 0.05);
    const speed = paused || reducedMotion ? 0 : Math.min(1.75, Math.max(0, globalFlowSpeed));
    offsetRef.current += dt * speed * 1.15;

    const baseCol = new THREE.Color(theme.beltBase);
    const chevCol = new THREE.Color(theme.beltChevron);
    beltMaterials.forEach((mat) => {
      mat.uniforms.uBaseColor!.value.lerp(baseCol, 0.12);
      mat.uniforms.uChevronColor!.value.lerp(chevCol, 0.12);
      mat.uniforms.uOffset!.value = offsetRef.current;
    });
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
      {CONVEYOR_SEGMENTS.map((seg, idx) => {
        const cx = (seg.x0 + seg.x1) / 2;
        const cz = (seg.z0 + seg.z1) / 2;
        const angle = Math.atan2(seg.x1 - seg.x0, seg.z1 - seg.z0);
        return (
          <group key={`seg-${idx}`} position={[cx, BELT_Y, cz]} rotation={[0, angle, 0]}>
            {/* 支脚底座 */}
            <mesh position={[0, -0.1, 0]} receiveShadow castShadow>
              <boxGeometry args={[BELT_WIDTH + 0.14, 0.16, seg.len + 0.04]} />
              <meshStandardMaterial color={theme.beltRail} roughness={0.62} />
            </mesh>
            {/* 履带流光表面 */}
            <mesh position={[0, 0.005, 0]} rotation={[-Math.PI / 2, 0, 0]} receiveShadow>
              <planeGeometry args={[BELT_WIDTH - 0.08, seg.len + 0.02]} />
              <primitive object={beltMaterials[idx]!} attach="material" />
            </mesh>
            {/* 两侧导轨（精准对齐分段长度，避免弯道交叉穿插） */}
            <mesh position={[-(BELT_WIDTH * 0.5 + 0.03), 0.03, 0]} castShadow>
              <boxGeometry args={[0.065, 0.09, Math.max(0.2, seg.len - 0.02)]} />
              <meshStandardMaterial color={theme.brassTrim} roughness={0.4} metalness={0.65} />
            </mesh>
            <mesh position={[BELT_WIDTH * 0.5 + 0.03, 0.03, 0]} castShadow>
              <boxGeometry args={[0.065, 0.09, Math.max(0.2, seg.len - 0.02)]} />
              <meshStandardMaterial color={theme.brassTrim} roughness={0.4} metalness={0.65} />
            </mesh>
          </group>
        );
      })}

      {/* 流转变形作品载体 */}
      {tokens.map((tk) => (
        <WorkToken
          key={tk.id}
          index={tk.id}
          stages={stages}
          paused={paused}
          reducedMotion={reducedMotion}
          baseT={tk.baseT}
        />
      ))}
    </group>
  );
}
