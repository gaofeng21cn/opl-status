import * as THREE from 'three';
import type { FactoryStageId } from '../data/types.ts';

export interface StationSlotLayout {
  id: FactoryStageId;
  step: number;
  position: [number, number, number];
  size: [number, number]; // [width, depth]
  facingZ: 1 | -1;
  beltAnchorZ: number;
  chuteXOffset: number;
}

export const BASE_WIDTH = 19.6;
export const BASE_DEPTH = 11.4;
export const FLOOR_Y = 0;
export const PLINTH_HEIGHT = 0.16;
export const BELT_Y = 0.24;
export const BELT_WIDTH = 0.72;

export const STATION_LAYOUTS: StationSlotLayout[] = [
  // 后排 · 前区（前期筹备工作室，左 → 右）
  {
    id: 'research',
    step: 1,
    position: [-5.6, FLOOR_Y, -3.0],
    size: [4.2, 2.95],
    facingZ: 1,
    beltAnchorZ: -0.92,
    chuteXOffset: 0.45,
  },
  {
    id: 'script',
    step: 2,
    position: [0, FLOOR_Y, -3.0],
    size: [4.2, 2.95],
    facingZ: 1,
    beltAnchorZ: -0.92,
    chuteXOffset: 0.25,
  },
  {
    id: 'assets',
    step: 3,
    position: [5.6, FLOOR_Y, -3.0],
    size: [4.2, 2.95],
    facingZ: 1,
    beltAnchorZ: -0.92,
    chuteXOffset: -0.35,
  },

  // 前排 · 后区（自动化生产与发布车间，右 → 左）
  {
    id: 'audio',
    step: 4,
    position: [6.4, FLOOR_Y, 2.95],
    size: [2.75, 2.95],
    facingZ: -1,
    beltAnchorZ: 0.92,
    chuteXOffset: 0,
  },
  {
    id: 'srt',
    step: 5,
    position: [3.2, FLOOR_Y, 2.95],
    size: [2.75, 2.95],
    facingZ: -1,
    beltAnchorZ: 0.92,
    chuteXOffset: 0,
  },
  {
    id: 'video',
    step: 6,
    position: [0, FLOOR_Y, 2.95],
    size: [2.95, 2.95],
    facingZ: -1,
    beltAnchorZ: 0.92,
    chuteXOffset: 0,
  },
  {
    id: 'cover',
    step: 7,
    position: [-3.2, FLOOR_Y, 2.95],
    size: [2.75, 2.95],
    facingZ: -1,
    beltAnchorZ: 0.92,
    chuteXOffset: -0.35,
  },
  {
    id: 'publish',
    step: 8,
    position: [-6.55, FLOOR_Y, 2.95],
    size: [3.15, 2.95],
    facingZ: -1,
    beltAnchorZ: 0.92,
    chuteXOffset: 0,
  },
];

export const LAYOUT_BY_ID: Record<FactoryStageId, StationSlotLayout> = Object.fromEntries(
  STATION_LAYOUTS.map((l) => [l.id, l]),
) as Record<FactoryStageId, StationSlotLayout>;

/**
 * 圆滑 U 型样条传送带路径控制点：
 * 从 ① 调研左端出发 → 穿过 ② ③ → 右侧大曲率圆弧穿过合规质检闸门 → 经过 ④ ⑤ ⑥ ⑦ → ⑧ 发布台
 */
interface Segment {
  x0: number;
  z0: number;
  x1: number;
  z1: number;
  len: number;
  stageIndex: number;
}

const SPLINE_POINTS_3D: THREE.Vector3[] = [
  new THREE.Vector3(-7.65, BELT_Y, -0.92),
  new THREE.Vector3(-5.15, BELT_Y, -0.92),
  new THREE.Vector3(-2.6, BELT_Y, -0.92),
  new THREE.Vector3(0.25, BELT_Y, -0.92),
  new THREE.Vector3(3.2, BELT_Y, -0.92),
  new THREE.Vector3(5.8, BELT_Y, -0.92),
  new THREE.Vector3(7.38, BELT_Y, -0.91),
  new THREE.Vector3(8.08, BELT_Y, -0.68),
  new THREE.Vector3(8.38, BELT_Y, -0.28),
  new THREE.Vector3(8.38, BELT_Y, 0.28),
  new THREE.Vector3(8.08, BELT_Y, 0.68),
  new THREE.Vector3(7.38, BELT_Y, 0.91),
  new THREE.Vector3(5.6, BELT_Y, 0.92),
  new THREE.Vector3(3.2, BELT_Y, 0.92),
  new THREE.Vector3(0.0, BELT_Y, 0.92),
  new THREE.Vector3(-3.2, BELT_Y, 0.92),
  new THREE.Vector3(-5.8, BELT_Y, 0.92),
  new THREE.Vector3(-7.7, BELT_Y, 0.92),
];

export const CONVEYOR_CURVE = new THREE.CatmullRomCurve3(
  SPLINE_POINTS_3D,
  false,
  'centripetal',
  0.35,
);

export const CONVEYOR_TOTAL_LENGTH = CONVEYOR_CURVE.getLength();

function resolveStageIndexAt(x: number, z: number): number {
  if (z <= 0) {
    if (x < -2.75) return 0; // ① 调研
    if (x < 2.85) return 1; // ② 脚本
    return 2; // ③ 剪纸资产 + 右上半弯
  }
  if (x > 4.8) return 3; // ④ 配音
  if (x > 1.6) return 4; // ⑤ 字幕对齐
  if (x > -1.6) return 5; // ⑥ 画面渲染
  if (x > -4.85) return 6; // ⑦ 封面入库
  return 7; // ⑧ 双通道发布
}

const DISCRETE_STEPS = 88;
export const CONVEYOR_SEGMENTS: Segment[] = [];
for (let i = 0; i < DISCRETE_STEPS; i += 1) {
  const p0 = CONVEYOR_CURVE.getPointAt(i / DISCRETE_STEPS);
  const p1 = CONVEYOR_CURVE.getPointAt((i + 1) / DISCRETE_STEPS);
  const mx = (p0.x + p1.x) * 0.5;
  const mz = (p0.z + p1.z) * 0.5;
  CONVEYOR_SEGMENTS.push({
    x0: p0.x,
    z0: p0.z,
    x1: p1.x,
    z1: p1.z,
    len: Math.hypot(p1.x - p0.x, p1.z - p0.z),
    stageIndex: resolveStageIndexAt(mx, mz),
  });
}

/**
 * 工位正前方驻留节拍点（归一化 t），包裹经过时会产生微妙的减速驻留“被加工”节奏感
 */
export const STATION_PROCESS_STOPS: number[] = [
  0.07, // ① 调研交接处
  0.22, // ② 脚本盖章处
  0.37, // ③ 剪纸封箱处
  0.495, // 合规质检闸门正中心
  0.60, // ④ 配音灌录处
  0.69, // ⑤ 字幕压制处
  0.78, // ⑥ 视频合成处
  0.87, // ⑦ 质检封条处
  0.96, // ⑧ 发布终端处
];

export interface ConveyorSample {
  x: number;
  z: number;
  angle: number;
  bankAngle: number;
  stageIndex: number;
  nearGate: boolean;
  dwellFactor: number; // 0..1 (1 = right inside a station/gate processing pocket)
}

const _pt = new THREE.Vector3();
const _tan = new THREE.Vector3();
const _tanAhead = new THREE.Vector3();
const _tanBehind = new THREE.Vector3();

export function sampleConveyorPoint(tNormalized: number): ConveyorSample {
  const t = Math.min(0.9999, Math.max(0.0, ((tNormalized % 1) + 1) % 1));
  CONVEYOR_CURVE.getPointAt(t, _pt);
  CONVEYOR_CURVE.getTangentAt(t, _tan);

  const eps = 0.014;
  CONVEYOR_CURVE.getTangentAt(Math.min(0.9999, t + eps), _tanAhead);
  CONVEYOR_CURVE.getTangentAt(Math.max(0.0, t - eps), _tanBehind);

  const angle = Math.atan2(_tan.x, _tan.z);
  const aAhead = Math.atan2(_tanAhead.x, _tanAhead.z);
  const aBehind = Math.atan2(_tanBehind.x, _tanBehind.z);
  let dAng = aAhead - aBehind;
  while (dAng > Math.PI) dAng -= Math.PI * 2;
  while (dAng < -Math.PI) dAng += Math.PI * 2;

  // 过弯离心内倾角（弧度），限制在 ±0.20 rad 内优雅自然
  const bankAngle = THREE.MathUtils.clamp(-dAng * 0.22, -0.2, 0.2);

  let dwellFactor = 0;
  for (const stopT of STATION_PROCESS_STOPS) {
    const dist = Math.abs(t - stopT);
    if (dist < 0.022) {
      const f = 1 - dist / 0.022;
      if (f > dwellFactor) dwellFactor = f;
    }
  }

  const nearGate = Math.abs(_pt.x - 8.35) < 0.55 && Math.abs(_pt.z) < 0.46;

  return {
    x: _pt.x,
    z: _pt.z,
    angle,
    bankAngle,
    stageIndex: resolveStageIndexAt(_pt.x, _pt.z),
    nearGate,
    dwellFactor,
  };
}

export const COMPLIANCE_GATE_POS: [number, number, number] = [8.35, FLOOR_Y, 0];

export const DEFAULT_CAMERA_POS: [number, number, number] = [14.5, 16.5, 16.8];
export const DEFAULT_CAMERA_TARGET: [number, number, number] = [0, 0.35, 0.1];
export const DEFAULT_CAMERA_ZOOM = 50;
