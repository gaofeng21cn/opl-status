import { useMemo } from 'react';
import * as THREE from 'three';
import { BASE_DEPTH, BASE_WIDTH, COMPLIANCE_GATE_POS } from './layout.ts';
import type { SceneThemePalette } from './themePalette.ts';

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
    ctx.fillStyle = isDark ? 'rgba(20, 26, 36, 0.78)' : 'rgba(255, 252, 246, 0.85)';
    ctx.beginPath();
    ctx.roundRect(12, 14, 488, 68, 16);
    ctx.fill();
    ctx.strokeStyle = isDark ? 'rgba(184, 144, 73, 0.55)' : 'rgba(140, 101, 70, 0.35)';
    ctx.lineWidth = 2.5;
    ctx.stroke();

    ctx.fillStyle = isDark ? '#f4ede1' : '#3a2d21';
    ctx.font = '600 28px "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(title, 256, 39);

    ctx.fillStyle = isDark ? '#a89f90' : '#7a6855';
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

interface WorkshopBaseProps {
  theme: SceneThemePalette;
  complianceOk: boolean;
}

export function WorkshopBase({ theme, complianceOk }: WorkshopBaseProps) {
  const isDark = theme.mode === 'night';

  const preprodTex = useMemo(
    () => createSectionLabelTexture('前期筹备工作室', '步骤 1 — 3 · 选题、脚本与剪纸资产', isDark),
    [isDark],
  );
  const prodTex = useMemo(
    () => createSectionLabelTexture('自动化生产与发布车间', '步骤 4 — 8 · 配音、渲染、入库与双通道同步', isDark),
    [isDark],
  );
  const gateTex = useMemo(() => createGateSignTexture(isDark), [isDark]);

  const frameThickness = 0.42;
  const baseDepthHeight = 0.86;
  const wallHeight = 2.65;

  return (
    <group name="workshop-base">
      {/* 精装胡桃木底层托盘 */}
      <mesh position={[0, -baseDepthHeight * 0.5 - 0.14, 0]} receiveShadow castShadow>
        <boxGeometry args={[BASE_WIDTH + 0.9, baseDepthHeight, BASE_DEPTH + 0.9]} />
        <meshStandardMaterial color={theme.woodBaseDark} roughness={0.62} metalness={0.05} />
      </mesh>

      {/* 胡桃木边框上沿 */}
      <mesh position={[0, -0.09, 0]} receiveShadow castShadow>
        <boxGeometry args={[BASE_WIDTH + frameThickness * 2, 0.22, BASE_DEPTH + frameThickness * 2]} />
        <meshStandardMaterial color={theme.woodFrame} roughness={0.54} metalness={0.04} />
      </mesh>

      {/* 展台黄铜压条 */}
      <mesh position={[0, -0.01, (BASE_DEPTH + frameThickness * 2) / 2 - 0.02]}>
        <boxGeometry args={[BASE_WIDTH + frameThickness * 2 + 0.04, 0.08, 0.06]} />
        <meshStandardMaterial color={theme.brassTrim} roughness={0.34} metalness={0.82} />
      </mesh>
      <mesh position={[0, -0.01, -(BASE_DEPTH + frameThickness * 2) / 2 + 0.02]}>
        <boxGeometry args={[BASE_WIDTH + frameThickness * 2 + 0.04, 0.08, 0.06]} />
        <meshStandardMaterial color={theme.brassTrim} roughness={0.34} metalness={0.82} />
      </mesh>
      <mesh position={[(BASE_WIDTH + frameThickness * 2) / 2 - 0.02, -0.01, 0]}>
        <boxGeometry args={[0.06, 0.08, BASE_DEPTH + frameThickness * 2 + 0.04]} />
        <meshStandardMaterial color={theme.brassTrim} roughness={0.34} metalness={0.82} />
      </mesh>
      <mesh position={[-(BASE_WIDTH + frameThickness * 2) / 2 + 0.02, -0.01, 0]}>
        <boxGeometry args={[0.06, 0.08, BASE_DEPTH + frameThickness * 2 + 0.04]} />
        <meshStandardMaterial color={theme.brassTrim} roughness={0.34} metalness={0.82} />
      </mesh>

      {/* 前区地坪（暖木色 · 前期筹备） */}
      <mesh position={[0, 0.001, -BASE_DEPTH / 4]} receiveShadow>
        <boxGeometry args={[BASE_WIDTH - 0.04, 0.04, BASE_DEPTH / 2]} />
        <meshStandardMaterial color={theme.preprodFloor} roughness={0.78} />
      </mesh>

      {/* 后区地坪（水磨石灰 · 生产与发布） */}
      <mesh position={[0, 0.001, BASE_DEPTH / 4]} receiveShadow>
        <boxGeometry args={[BASE_WIDTH - 0.04, 0.04, BASE_DEPTH / 2]} />
        <meshStandardMaterial color={theme.productionFloor} roughness={0.68} />
      </mesh>

      {/* 分区嵌条 */}
      <mesh position={[0, 0.023, 0]} receiveShadow>
        <boxGeometry args={[BASE_WIDTH - 0.2, 0.014, 0.14]} />
        <meshStandardMaterial color={theme.floorDivider} roughness={0.55} />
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

      {/* 双区微缩匾额：前区挂后墙上方居中，避免被 1 号书架遮挡；后区贴前沿空地 */}
      <group position={[-2.8, 2.28, -BASE_DEPTH / 2 + 0.34]}>
        <mesh castShadow>
          <boxGeometry args={[4.45, 0.86, 0.08]} />
          <meshStandardMaterial color={theme.woodBaseDark} roughness={0.55} />
        </mesh>
        <mesh position={[0, 0, 0.045]}>
          <planeGeometry args={[4.3, 0.8]} />
          <meshBasicMaterial map={preprodTex} transparent />
        </mesh>
      </group>
      <mesh position={[0, 0.032, 5.02]} rotation={[-Math.PI / 2, 0, 0]}>
        <planeGeometry args={[5.0, 0.92]} />
        <meshBasicMaterial map={prodTex} transparent />
      </mesh>

      {/* 后侧半高微缩矮墙 */}
      <mesh position={[0, wallHeight / 2, -BASE_DEPTH / 2 + 0.14]} castShadow receiveShadow>
        <boxGeometry args={[BASE_WIDTH, wallHeight, 0.28]} />
        <meshStandardMaterial color={theme.wallColor} roughness={0.84} />
      </mesh>
      {/* 后墙木质顶帽 */}
      <mesh position={[0, wallHeight + 0.05, -BASE_DEPTH / 2 + 0.14]} castShadow>
        <boxGeometry args={[BASE_WIDTH + 0.12, 0.12, 0.38]} />
        <meshStandardMaterial color={theme.wallTrim} roughness={0.62} />
      </mesh>
      {/* 后墙三扇微缩圆拱采光窗 */}
      {[-5.6, 0, 5.6].map((wx) => (
        <group key={`win-${wx}`} position={[wx, 1.48, -BASE_DEPTH / 2 + 0.3]}>
          <mesh>
            <boxGeometry args={[2.1, 1.12, 0.08]} />
            <meshStandardMaterial color={theme.wallTrim} roughness={0.6} />
          </mesh>
          <mesh position={[0, 0, 0.03]}>
            <boxGeometry args={[1.88, 0.92, 0.05]} />
            <meshStandardMaterial
              color={theme.windowGlass}
              emissive={theme.windowGlow}
              emissiveIntensity={isDark ? 0.45 : 0.2}
              roughness={0.18}
              metalness={0.1}
            />
          </mesh>
          {/* 窗棂 */}
          <mesh position={[0, 0, 0.06]}>
            <boxGeometry args={[0.06, 0.94, 0.04]} />
            <meshStandardMaterial color={theme.wallTrim} roughness={0.65} />
          </mesh>
          <mesh position={[0, 0, 0.06]}>
            <boxGeometry args={[1.9, 0.06, 0.04]} />
            <meshStandardMaterial color={theme.wallTrim} roughness={0.65} />
          </mesh>
        </group>
      ))}

      {/* 左侧半高微缩矮墙（留开前排视野） */}
      <mesh position={[-BASE_WIDTH / 2 + 0.14, wallHeight / 2, -2.55]} castShadow receiveShadow>
        <boxGeometry args={[0.28, wallHeight, BASE_DEPTH / 2 + 0.6]} />
        <meshStandardMaterial color={theme.wallColor} roughness={0.84} />
      </mesh>
      <mesh position={[-BASE_WIDTH / 2 + 0.14, wallHeight + 0.05, -2.55]} castShadow>
        <boxGeometry args={[0.38, 0.12, BASE_DEPTH / 2 + 0.72]} />
        <meshStandardMaterial color={theme.wallTrim} roughness={0.62} />
      </mesh>

      {/* 角落纸艺盆栽（增加手作工坊生活气息） */}
      {[
        [-8.85, -4.65],
        [8.85, -4.65],
      ].map(([px, pz], idx) => (
        <group key={`plant-${idx}`} position={[px, 0.02, pz]}>
          <mesh position={[0, 0.22, 0]} castShadow receiveShadow>
            <cylinderGeometry args={[0.24, 0.18, 0.42, 10]} />
            <meshStandardMaterial color="#c97b55" roughness={0.78} />
          </mesh>
          <mesh position={[0, 0.62, 0]} castShadow>
            <dodecahedronGeometry args={[0.34, 0]} />
            <meshStandardMaterial color="#4e8f65" roughness={0.82} />
          </mesh>
          <mesh position={[0.16, 0.85, -0.06]} castShadow>
            <dodecahedronGeometry args={[0.22, 0]} />
            <meshStandardMaterial color="#67a879" roughness={0.82} />
          </mesh>
        </group>
      ))}

      {/* 右侧合规质检闸门（衔接前区第 3 步与后区第 4 步） */}
      <group position={COMPLIANCE_GATE_POS} name="compliance-gate">
        <mesh position={[-0.78, 0.92, 0]} castShadow receiveShadow>
          <boxGeometry args={[0.26, 1.84, 0.72]} />
          <meshStandardMaterial color={theme.wallTrim} roughness={0.58} />
        </mesh>
        <mesh position={[0.78, 0.92, 0]} castShadow receiveShadow>
          <boxGeometry args={[0.26, 1.84, 0.72]} />
          <meshStandardMaterial color={theme.wallTrim} roughness={0.58} />
        </mesh>
        <mesh position={[0, 1.9, 0]} castShadow receiveShadow>
          <boxGeometry args={[1.92, 0.3, 0.8]} />
          <meshStandardMaterial color={theme.woodFrame} roughness={0.52} />
        </mesh>
        {/* 闸门双面标识牌 */}
        <mesh position={[0, 2.26, 0.18]}>
          <boxGeometry args={[1.66, 0.44, 0.08]} />
          <meshStandardMaterial color={theme.woodBaseDark} roughness={0.5} />
        </mesh>
        <mesh position={[0, 2.26, 0.23]}>
          <planeGeometry args={[1.56, 0.38]} />
          <meshBasicMaterial map={gateTex} />
        </mesh>
        {/* 闸门顶部语义状态灯 */}
        <mesh position={[0, 2.58, 0]}>
          <sphereGeometry args={[0.13, 16, 16]} />
          <meshStandardMaterial
            color={complianceOk ? '#10b981' : '#ef4444'}
            emissive={complianceOk ? '#10b981' : '#ef4444'}
            emissiveIntensity={isDark ? 1.8 : 0.95}
            roughness={0.25}
          />
        </mesh>
      </group>
    </group>
  );
}
