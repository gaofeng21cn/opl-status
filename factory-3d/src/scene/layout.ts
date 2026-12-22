import type { FactoryStageId } from '../data/types.ts';

export interface StationSlotLayout {
  id: FactoryStageId;
  step: number;
  position: [number, number, number];
  size: [number, number]; // [width, depth]
  facingZ: 1 | -1;
}

export const BASE_WIDTH = 19.6;
export const BASE_DEPTH = 11.4;
export const FLOOR_Y = 0;
export const PLINTH_HEIGHT = 0.16;
export const BELT_Y = 0.24;
export const BELT_WIDTH = 0.72;

export const STATION_LAYOUTS: StationSlotLayout[] = [
  // 后排 · 前区（前期筹备工作室，左 → 右）
  { id: 'research', step: 1, position: [-5.6, FLOOR_Y, -3.0], size: [4.2, 2.95], facingZ: 1 },
  { id: 'script', step: 2, position: [0, FLOOR_Y, -3.0], size: [4.2, 2.95], facingZ: 1 },
  { id: 'assets', step: 3, position: [5.6, FLOOR_Y, -3.0], size: [4.2, 2.95], facingZ: 1 },

  // 前排 · 后区（自动化生产与发布车间，右 → 左）
  { id: 'audio', step: 4, position: [6.4, FLOOR_Y, 2.95], size: [2.75, 2.95], facingZ: -1 },
  { id: 'srt', step: 5, position: [3.2, FLOOR_Y, 2.95], size: [2.75, 2.95], facingZ: -1 },
  { id: 'video', step: 6, position: [0, FLOOR_Y, 2.95], size: [2.95, 2.95], facingZ: -1 },
  { id: 'cover', step: 7, position: [-3.2, FLOOR_Y, 2.95], size: [2.75, 2.95], facingZ: -1 },
  { id: 'publish', step: 8, position: [-6.55, FLOOR_Y, 2.95], size: [3.15, 2.95], facingZ: -1 },
];

export const LAYOUT_BY_ID: Record<FactoryStageId, StationSlotLayout> = Object.fromEntries(
  STATION_LAYOUTS.map((l) => [l.id, l]),
) as Record<FactoryStageId, StationSlotLayout>;

/**
 * U 型圆角传送带中心线折点：
 * 从 ① 调研左端前侧出发，沿中央上方轨道穿过 ② ③ → 右侧合规质检弯道 → 沿中央下方轨道经过 ④ ⑤ ⑥ ⑦ → ⑧ 发布台
 */
interface Segment {
  x0: number;
  z0: number;
  x1: number;
  z1: number;
  len: number;
  stageIndex: number; // 0..7 映射该路段参考的阶段索引
}

const CONVEYOR_WAYPOINTS: Array<{ x: number; z: number; stageIndex: number }> = [
  { x: -7.6, z: -0.92, stageIndex: 0 },
  { x: -2.8, z: -0.92, stageIndex: 1 },
  { x: 2.8, z: -0.92, stageIndex: 2 },
  { x: 7.45, z: -0.92, stageIndex: 2 },
  { x: 8.35, z: -0.42, stageIndex: 2 },
  { x: 8.35, z: 0.42, stageIndex: 3 },
  { x: 7.45, z: 0.92, stageIndex: 3 },
  { x: 4.8, z: 0.92, stageIndex: 4 },
  { x: 1.6, z: 0.92, stageIndex: 5 },
  { x: -1.6, z: 0.92, stageIndex: 6 },
  { x: -4.8, z: 0.92, stageIndex: 7 },
  { x: -7.65, z: 0.92, stageIndex: 7 },
];

export const CONVEYOR_SEGMENTS: Segment[] = [];
let totalLen = 0;
for (let i = 0; i < CONVEYOR_WAYPOINTS.length - 1; i += 1) {
  const a = CONVEYOR_WAYPOINTS[i]!;
  const b = CONVEYOR_WAYPOINTS[i + 1]!;
  const len = Math.hypot(b.x - a.x, b.z - a.z);
  CONVEYOR_SEGMENTS.push({
    x0: a.x,
    z0: a.z,
    x1: b.x,
    z1: b.z,
    len,
    stageIndex: a.stageIndex,
  });
  totalLen += len;
}

export const CONVEYOR_TOTAL_LENGTH = totalLen;

export interface ConveyorSample {
  x: number;
  z: number;
  angle: number;
  stageIndex: number;
}

export function sampleConveyorPoint(tNormalized: number): ConveyorSample {
  const t = ((tNormalized % 1) + 1) % 1;
  let dist = t * CONVEYOR_TOTAL_LENGTH;
  for (const seg of CONVEYOR_SEGMENTS) {
    if (dist <= seg.len) {
      const f = seg.len > 0 ? dist / seg.len : 0;
      const x = seg.x0 + (seg.x1 - seg.x0) * f;
      const z = seg.z0 + (seg.z1 - seg.z0) * f;
      const angle = Math.atan2(seg.x1 - seg.x0, seg.z1 - seg.z0);
      return { x, z, angle, stageIndex: seg.stageIndex };
    }
    dist -= seg.len;
  }
  const last = CONVEYOR_SEGMENTS[CONVEYOR_SEGMENTS.length - 1]!;
  return {
    x: last.x1,
    z: last.z1,
    angle: Math.atan2(last.x1 - last.x0, last.z1 - last.z0),
    stageIndex: last.stageIndex,
  };
}

export const COMPLIANCE_GATE_POS: [number, number, number] = [8.35, FLOOR_Y, 0];

export const DEFAULT_CAMERA_POS: [number, number, number] = [14.5, 16.5, 16.8];
export const DEFAULT_CAMERA_TARGET: [number, number, number] = [0, 0.35, 0.1];
export const DEFAULT_CAMERA_ZOOM = 50;
