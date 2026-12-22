import { useEffect, useMemo, useRef } from 'react';
import { useFrame } from '@react-three/fiber';
import * as THREE from 'three';
import { BASE_DEPTH, BASE_WIDTH, COMPLIANCE_GATE_POS } from './layout.ts';
import type { SceneThemePalette } from './themePalette.ts';

const SUNBEAM_VERTEX = /* glsl */ `
  varying vec2 vUv;
  void main() {
    vUv = uv;
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  }
`;

const SUNBEAM_FRAGMENT = /* glsl */ `
  uniform vec3 uColor;
  uniform float uOpacity;
  varying vec2 vUv;
  void main() {
    float edgeFade = smoothstep(0.0, 0.28, vUv.x) * (1.0 - smoothstep(0.72, 1.0, vUv.x));
    float lengthFade = pow(1.0 - vUv.y, 1.35) * smoothstep(0.0, 0.14, vUv.y);
    gl_FragColor = vec4(uColor, edgeFade * lengthFade * uOpacity);
  }
`;

function createSectionLabelTexture(
  title: string,
  subtitle: string,
  isDark: boolean,
): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = 512;
  canvas.height = 96;
  const ctx = canvas.getContext('2d');
  if (ctx) {
    ctx.clearRect(0, 0, 512, 96);
    ctx.fillStyle = isDark ? 'rgba(20, 26, 36, 0.82)' : 'rgba(255, 252, 246, 0.90)';
    ctx.beginPath();
    ctx.roundRect(12, 14, 488, 68, 16);
    ctx.fill();
    ctx.strokeStyle = isDark ? 'rgba(202, 162, 86, 0.65)' : 'rgba(140, 101, 70, 0.38)';
    ctx.lineWidth = 2.5;
    ctx.stroke();

    ctx.fillStyle = isDark ? '#f4ede1' : '#3a2d21';
    ctx.font = '600 28px "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(title, 256, 39);

    ctx.fillStyle = isDark ? '#b6ad9e' : '#7a6855';
    ctx.font = '500 18px "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", sans-serif';
    ctx.fillText(subtitle, 256, 65);
  }
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 4;
  return tex;
}

function createGateSignTexture(isDark: boolean): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = 256;
  canvas.height = 64;
  const ctx = canvas.getContext('2d');
  if (ctx) {
    ctx.fillStyle = isDark ? '#1a2d27' : '#e6f4ee';
    ctx.beginPath();
    ctx.roundRect(4, 6, 248, 52, 10);
    ctx.fill();
    ctx.strokeStyle = '#10b981';
    ctx.lineWidth = 3;
    ctx.stroke();
    ctx.fillStyle = isDark ? '#8ff2cf' : '#0f6a4d';
    ctx.font = '700 24px "PingFang SC", "Hiragino Sans GB", sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText('合规质检闸门', 128, 33);
  }
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

function createDustSpriteTexture(): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = 32;
  canvas.height = 32;
  const ctx = canvas.getContext('2d');
  if (ctx) {
    const grad = ctx.createRadialGradient(16, 16, 1, 16, 16, 15);
    grad.addColorStop(0, 'rgba(255, 255, 255, 1)');
    grad.addColorStop(0.45, 'rgba(255, 248, 225, 0.65)');
    grad.addColorStop(1, 'rgba(255, 248, 225, 0)');
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, 32, 32);
  }
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

function WindowLightShafts({ isDark }: { isDark: boolean }) {
  const mat = useMemo(
    () =>
      new THREE.ShaderMaterial({
        uniforms: {
          uColor: { value: new THREE.Color(isDark ? '#6aa6ff' : '#f5c76b') },
          uOpacity: { value: isDark ? 0.14 : 0.12 },
        },
        vertexShader: SUNBEAM_VERTEX,
        fragmentShader: SUNBEAM_FRAGMENT,
        transparent: true,
        depthWrite: false,
        blending: isDark ? THREE.AdditiveBlending : THREE.NormalBlending,
        side: THREE.DoubleSide,
      }),
    [isDark],
  );

  useEffect(() => {
    return () => {
      mat.dispose();
    };
  }, [mat]);

  return (
    <group name="window-light-shafts">
      {[-5.6, 0, 5.6].map((wx) => (
        <group key={`shaft-${wx}`} position={[wx, 1.45, -BASE_DEPTH / 2 + 0.42]}>
          <mesh position={[0, -0.58, 1.25]} rotation={[-0.95, 0, 0]} material={mat}>
            <planeGeometry args={[1.85, 2.75]} />
          </mesh>
        </group>
      ))}
    </group>
  );
}

function AtmosphereMotes({
  isDark,
  paused,
  reducedMotion,
}: {
  isDark: boolean;
  paused: boolean;
  reducedMotion: boolean;
}) {
  const MOTE_COUNT = 54;
  const pointsRef = useRef<THREE.Points>(null);
  const spriteTex = useMemo(() => createDustSpriteTexture(), []);

  const { geometry, seeds } = useMemo(() => {
    const pos = new Float32Array(MOTE_COUNT * 3);
    const seedArr: Array<{ bx: number; by: number; bz: number; spd: number; ph: number }> = [];
    for (let i = 0; i < MOTE_COUNT; i += 1) {
      // Deterministic golden-ratio spread across the diorama volume
      const u = ((i * 0.6180339887) % 1);
      const v = (((i * 0.3819660112) + 0.17) % 1);
      const w = (((i * 0.7548776662) + 0.31) % 1);
      const bx = (u - 0.5) * (BASE_WIDTH - 2.2);
      const by = 0.45 + w * 2.45;
      const bz = (v - 0.5) * (BASE_DEPTH - 1.8);
      pos[i * 3] = bx;
      pos[i * 3 + 1] = by;
      pos[i * 3 + 2] = bz;
      seedArr.push({ bx, by, bz, spd: 0.35 + (i % 7) * 0.08, ph: i * 1.13 });
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    return { geometry: geo, seeds: seedArr };
  }, []);

  useEffect(() => {
    return () => {
      geometry.dispose();
      spriteTex.dispose();
    };
  }, [geometry, spriteTex]);

  useFrame(({ clock }) => {
    if (paused || reducedMotion || !pointsRef.current) return;
    const t = clock.getElapsedTime();
    const attr = geometry.getAttribute('position') as THREE.BufferAttribute;
    for (let i = 0; i < MOTE_COUNT; i += 1) {
      const s = seeds[i]!;
      attr.setXYZ(
        i,
        s.bx + Math.sin(t * s.spd + s.ph) * 0.28,
        s.by + Math.sin(t * (s.spd * 0.8) + s.ph * 0.7) * 0.22,
        s.bz + Math.cos(t * s.spd + s.ph) * 0.24,
      );
    }
    attr.needsUpdate = true;
  });

  return (
    <points ref={pointsRef} geometry={geometry}>
      <pointsMaterial
        map={spriteTex}
        color={isDark ? '#ffd584' : '#fff7df'}
        size={isDark ? 0.19 : 0.14}
        sizeAttenuation
        transparent
        opacity={isDark ? 0.72 : 0.48}
        blending={THREE.AdditiveBlending}
        depthWrite={false}
      />
    </points>
  );
}

interface WorkshopBaseProps {
  theme: SceneThemePalette;
  complianceOk: boolean;
  paused?: boolean;
  reducedMotion?: boolean;
}

export function WorkshopBase({
  theme,
  complianceOk,
  paused = false,
  reducedMotion = false,
}: WorkshopBaseProps) {
  const isDark = theme.mode === 'night';
  const gateLaserRef = useRef<THREE.Mesh>(null);

  const preprodTex = useMemo(
    () => createSectionLabelTexture('前期筹备工作室', '步骤 1 — 3 · 选题、脚本与剪纸资产', isDark),
    [isDark],
  );
  const prodTex = useMemo(
    () => createSectionLabelTexture('自动化生产与发布车间', '步骤 4 — 8 · 配音、渲染、入库与双通道同步', isDark),
    [isDark],
  );
  const gateTex = useMemo(() => createGateSignTexture(isDark), [isDark]);

  useEffect(() => {
    return () => {
      preprodTex.dispose();
      prodTex.dispose();
      gateTex.dispose();
    };
  }, [preprodTex, prodTex, gateTex]);

  useFrame(({ clock }) => {
    if (!gateLaserRef.current) return;
    if (!paused && !reducedMotion) {
      gateLaserRef.current.position.y = 0.88 + Math.sin(clock.getElapsedTime() * 2.6) * 0.56;
    } else {
      gateLaserRef.current.position.y = 0.9;
    }
  });

  const frameThickness = 0.42;
  const baseDepthHeight = 0.86;
  const wallHeight = 2.65;

  return (
    <group name="workshop-base">
      {/* 精装胡桃木底层托盘 */}
      <mesh position={[0, -baseDepthHeight * 0.5 - 0.14, 0]} receiveShadow castShadow>
        <boxGeometry args={[BASE_WIDTH + 0.9, baseDepthHeight, BASE_DEPTH + 0.9]} />
        <meshStandardMaterial color={theme.woodBaseDark} roughness={0.54} metalness={0.08} />
      </mesh>

      {/* 胡桃木边框上沿 */}
      <mesh position={[0, -0.09, 0]} receiveShadow castShadow>
        <boxGeometry args={[BASE_WIDTH + frameThickness * 2, 0.22, BASE_DEPTH + frameThickness * 2]} />
        <meshStandardMaterial color={theme.woodFrame} roughness={0.48} metalness={0.06} />
      </mesh>

      {/* 展台四周边角黄铜包角铆钉 + 压条 */}
      <mesh position={[0, -0.01, (BASE_DEPTH + frameThickness * 2) / 2 - 0.02]}>
        <boxGeometry args={[BASE_WIDTH + frameThickness * 2 + 0.04, 0.08, 0.06]} />
        <meshStandardMaterial color={theme.brassTrim} roughness={0.26} metalness={0.88} />
      </mesh>
      <mesh position={[0, -0.01, -(BASE_DEPTH + frameThickness * 2) / 2 + 0.02]}>
        <boxGeometry args={[BASE_WIDTH + frameThickness * 2 + 0.04, 0.08, 0.06]} />
        <meshStandardMaterial color={theme.brassTrim} roughness={0.26} metalness={0.88} />
      </mesh>
      <mesh position={[(BASE_WIDTH + frameThickness * 2) / 2 - 0.02, -0.01, 0]}>
        <boxGeometry args={[0.06, 0.08, BASE_DEPTH + frameThickness * 2 + 0.04]} />
        <meshStandardMaterial color={theme.brassTrim} roughness={0.26} metalness={0.88} />
      </mesh>
      <mesh position={[-(BASE_WIDTH + frameThickness * 2) / 2 + 0.02, -0.01, 0]}>
        <boxGeometry args={[0.06, 0.08, BASE_DEPTH + frameThickness * 2 + 0.04]} />
        <meshStandardMaterial color={theme.brassTrim} roughness={0.26} metalness={0.88} />
      </mesh>
      {[
        [-1, -1],
        [1, -1],
        [-1, 1],
        [1, 1],
      ].map(([sx, sz], ci) => (
        <mesh
          key={`corner-cap-${ci}`}
          position={[
            sx * ((BASE_WIDTH + frameThickness * 2) / 2 - 0.06),
            0.035,
            sz * ((BASE_DEPTH + frameThickness * 2) / 2 - 0.06),
          ]}
        >
          <cylinderGeometry args={[0.09, 0.1, 0.06, 14]} />
          <meshStandardMaterial color={theme.brassTrim} roughness={0.24} metalness={0.9} />
        </mesh>
      ))}

      {/* 前区地坪（暖木色 · 前期筹备） */}
      <mesh position={[0, 0.001, -BASE_DEPTH / 4]} receiveShadow>
        <boxGeometry args={[BASE_WIDTH - 0.04, 0.04, BASE_DEPTH / 2]} />
        <meshStandardMaterial color={theme.preprodFloor} roughness={0.74} />
      </mesh>

      {/* 后区地坪（水磨石灰 · 生产与发布） */}
      <mesh position={[0, 0.001, BASE_DEPTH / 4]} receiveShadow>
        <boxGeometry args={[BASE_WIDTH - 0.04, 0.04, BASE_DEPTH / 2]} />
        <meshStandardMaterial color={theme.productionFloor} roughness={0.64} />
      </mesh>

      {/* 中央走廊嵌条 */}
      <mesh position={[0, 0.023, 0]} receiveShadow>
        <boxGeometry args={[BASE_WIDTH - 0.2, 0.014, 0.16]} />
        <meshStandardMaterial color={theme.floorDivider} roughness={0.5} metalness={0.15} />
      </mesh>

      {/* 地面木地板细缝 / 生产区网格参考线 */}
      {[-6, -3, 0, 3, 6].map((x) => (
        <mesh key={`pgrid-${x}`} position={[x, 0.022, BASE_DEPTH / 4]}>
          <boxGeometry args={[0.03, 0.008, BASE_DEPTH / 2 - 0.4]} />
          <meshStandardMaterial color={isDark ? '#2c3547' : '#c6cfd8'} roughness={0.8} />
        </mesh>
      ))}
      {[-4.2, -2.6, -1.0].map((z) => (
        <mesh key={`wgrid-${z}`} position={[0, 0.022, z]}>
          <boxGeometry args={[BASE_WIDTH - 0.4, 0.008, 0.03]} />
          <meshStandardMaterial color={isDark ? '#4a392b' : '#d2be9d'} roughness={0.82} />
        </mesh>
      ))}

      {/* 双区微缩匾额：前区挂后墙上方居中，后区挂右前侧展台空白地坪，为前排工位铭牌留出清爽空间 */}
      <group position={[-2.8, 2.28, -BASE_DEPTH / 2 + 0.34]}>
        <mesh castShadow>
          <boxGeometry args={[4.45, 0.86, 0.08]} />
          <meshStandardMaterial color={theme.woodBaseDark} roughness={0.5} />
        </mesh>
        <mesh position={[0, 0, 0.045]}>
          <planeGeometry args={[4.3, 0.8]} />
          <meshBasicMaterial map={preprodTex} transparent />
        </mesh>
      </group>
      <mesh position={[0, 0.032, 5.32]} rotation={[-Math.PI / 2, 0, 0]}>
        <planeGeometry args={[3.9, 0.68]} />
        <meshBasicMaterial map={prodTex} transparent />
      </mesh>

      {/* 后侧半高微缩矮墙 */}
      <mesh position={[0, wallHeight / 2, -BASE_DEPTH / 2 + 0.14]} castShadow receiveShadow>
        <boxGeometry args={[BASE_WIDTH, wallHeight, 0.28]} />
        <meshStandardMaterial color={theme.wallColor} roughness={0.82} />
      </mesh>
      <mesh position={[0, wallHeight + 0.05, -BASE_DEPTH / 2 + 0.14]} castShadow>
        <boxGeometry args={[BASE_WIDTH + 0.12, 0.12, 0.38]} />
        <meshStandardMaterial color={theme.wallTrim} roughness={0.58} />
      </mesh>

      {/* 后墙三扇微缩采光窗 */}
      {[-5.6, 0, 5.6].map((wx) => (
        <group key={`win-${wx}`} position={[wx, 1.48, -BASE_DEPTH / 2 + 0.3]}>
          <mesh>
            <boxGeometry args={[2.1, 1.12, 0.08]} />
            <meshStandardMaterial color={theme.wallTrim} roughness={0.56} />
          </mesh>
          <mesh position={[0, 0, 0.03]}>
            <boxGeometry args={[1.88, 0.92, 0.05]} />
            <meshStandardMaterial
              color={theme.windowGlass}
              emissive={theme.windowGlow}
              emissiveIntensity={isDark ? 0.65 : 0.35}
              roughness={0.14}
              metalness={0.15}
            />
          </mesh>
          <mesh position={[0, 0, 0.06]}>
            <boxGeometry args={[0.06, 0.94, 0.04]} />
            <meshStandardMaterial color={theme.wallTrim} roughness={0.62} />
          </mesh>
          <mesh position={[0, 0, 0.06]}>
            <boxGeometry args={[1.9, 0.06, 0.04]} />
            <meshStandardMaterial color={theme.wallTrim} roughness={0.62} />
          </mesh>
        </group>
      ))}

      {/* 采光窗斜射体积光束 + 室内漂浮微尘/萤火粒子 */}
      <WindowLightShafts isDark={isDark} />
      <AtmosphereMotes isDark={isDark} paused={paused} reducedMotion={reducedMotion} />

      {/* 左侧半高微缩矮墙 */}
      <mesh position={[-BASE_WIDTH / 2 + 0.14, wallHeight / 2, -2.55]} castShadow receiveShadow>
        <boxGeometry args={[0.28, wallHeight, BASE_DEPTH / 2 + 0.6]} />
        <meshStandardMaterial color={theme.wallColor} roughness={0.82} />
      </mesh>
      <mesh position={[-BASE_WIDTH / 2 + 0.14, wallHeight + 0.05, -2.55]} castShadow>
        <boxGeometry args={[0.38, 0.12, BASE_DEPTH / 2 + 0.72]} />
        <meshStandardMaterial color={theme.wallTrim} roughness={0.58} />
      </mesh>

      {/* 角落纸艺盆栽 + 画卷木桶微缩生活摆件 */}
      {[
        [-8.85, -4.65],
        [8.85, -4.65],
      ].map(([px, pz], idx) => (
        <group key={`plant-${idx}`} position={[px, 0.02, pz]}>
          <mesh position={[0, 0.22, 0]} castShadow receiveShadow>
            <cylinderGeometry args={[0.24, 0.18, 0.42, 12]} />
            <meshStandardMaterial color="#c97b55" roughness={0.74} />
          </mesh>
          <mesh position={[0, 0.62, 0]} castShadow>
            <dodecahedronGeometry args={[0.34, 0]} />
            <meshStandardMaterial color="#4e8f65" roughness={0.78} />
          </mesh>
          <mesh position={[0.16, 0.85, -0.06]} castShadow>
            <dodecahedronGeometry args={[0.22, 0]} />
            <meshStandardMaterial color="#67a879" roughness={0.78} />
          </mesh>
        </group>
      ))}

      {/* 左前侧微缩原纸画轴木桶（呼应剪纸手作坊主题） */}
      <group position={[-8.65, 0.02, -1.55]}>
        <mesh position={[0, 0.24, 0]} castShadow receiveShadow>
          <cylinderGeometry args={[0.24, 0.21, 0.48, 14]} />
          <meshStandardMaterial color={theme.woodFrame} roughness={0.62} />
        </mesh>
        <mesh position={[0, 0.34, 0]}>
          <cylinderGeometry args={[0.248, 0.248, 0.035, 14]} />
          <meshStandardMaterial color={theme.brassTrim} roughness={0.3} metalness={0.85} />
        </mesh>
        {[
          [-0.07, 0.52, 0.04, 0.14],
          [0.08, 0.56, -0.03, -0.18],
          [0.0, 0.50, -0.08, 0.08],
        ].map(([sx, sy, sz, tilt], si) => (
          <mesh key={si} position={[sx, sy, sz]} rotation={[tilt, 0, -tilt * 0.8]} castShadow>
            <cylinderGeometry args={[0.048, 0.048, 0.38, 10]} />
            <meshStandardMaterial color={si === 1 ? '#f6dc84' : '#fff8ea'} roughness={0.8} />
          </mesh>
        ))}
      </group>

      {/* 右侧合规质检闸门（配备动态光学扫描激光幕帘） */}
      <group position={COMPLIANCE_GATE_POS} name="compliance-gate">
        <mesh position={[-0.78, 0.92, 0]} castShadow receiveShadow>
          <boxGeometry args={[0.26, 1.84, 0.72]} />
          <meshStandardMaterial color={theme.wallTrim} roughness={0.54} />
        </mesh>
        <mesh position={[0.78, 0.92, 0]} castShadow receiveShadow>
          <boxGeometry args={[0.26, 1.84, 0.72]} />
          <meshStandardMaterial color={theme.wallTrim} roughness={0.54} />
        </mesh>
        <mesh position={[0, 1.9, 0]} castShadow receiveShadow>
          <boxGeometry args={[1.92, 0.3, 0.8]} />
          <meshStandardMaterial color={theme.woodFrame} roughness={0.48} />
        </mesh>
        {/* 闸门光学质检幕帘 + 上下扫光激光线 */}
        <mesh position={[0, 0.95, 0]}>
          <planeGeometry args={[1.28, 1.52]} />
          <meshBasicMaterial
            color={complianceOk ? '#10b981' : '#ef4444'}
            transparent
            opacity={isDark ? 0.13 : 0.08}
            side={THREE.DoubleSide}
            depthWrite={false}
          />
        </mesh>
        <mesh ref={gateLaserRef} position={[0, 0.9, 0]}>
          <boxGeometry args={[1.3, 0.028, 0.12]} />
          <meshStandardMaterial
            color={complianceOk ? '#34d399' : '#f87171'}
            emissive={complianceOk ? '#10b981' : '#ef4444'}
            emissiveIntensity={isDark ? 2.1 : 1.1}
            transparent
            opacity={0.85}
          />
        </mesh>
        {/* 闸门双面标识牌 + 顶部黄铜猫头鹰栖木横杆 */}
        <mesh position={[0, 2.24, 0.18]}>
          <boxGeometry args={[1.66, 0.42, 0.08]} />
          <meshStandardMaterial color={theme.woodBaseDark} roughness={0.48} />
        </mesh>
        <mesh position={[0, 2.24, 0.23]}>
          <planeGeometry args={[1.56, 0.36]} />
          <meshBasicMaterial map={gateTex} />
        </mesh>
        <mesh position={[0, 2.48, 0.16]} rotation={[0, 0, Math.PI / 2]}>
          <cylinderGeometry args={[0.028, 0.028, 0.56, 12]} />
          <meshStandardMaterial color={theme.brassTrim} roughness={0.26} metalness={0.88} />
        </mesh>
        {/* 闸门两侧立柱顶部对称语义状态灯（零遮挡标识牌与猫头鹰） */}
        {[-0.78, 0.78].map((lx, li) => (
          <mesh key={li} position={[lx, 2.13, 0.22]}>
            <sphereGeometry args={[0.095, 14, 14]} />
            <meshStandardMaterial
              color={complianceOk ? '#10b981' : '#ef4444'}
              emissive={complianceOk ? '#10b981' : '#ef4444'}
              emissiveIntensity={isDark ? 2.0 : 1.05}
              roughness={0.22}
            />
          </mesh>
        ))}
      </group>
    </group>
  );
}
